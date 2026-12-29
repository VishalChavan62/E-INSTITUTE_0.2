// src/pages/hod/HodDashboard.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Building2,
  Calendar,
  CalendarClock,
  CheckCircle2,
  CheckSquare,
  ClipboardCheck,
  Clock,
  FileSpreadsheet,
  FlaskConical,
  GraduationCap,
  Megaphone,
  Percent,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  UserPlus,
  Users,
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import {
  fetchHodBranchFaculty,
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
} from '../../lib/hodHelpers';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import { BranchRow, fetchBranchesSafe, fetchCampusSettingsSafe, isMissingRpcError } from '../../lib/adminHelpers';
import MfaEnrollmentPanel from '../../components/common/MfaEnrollmentPanel';
import { fetchActiveSubjectAllocationsSafe } from '../../lib/subjectHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  resolveSemesterAfterYearChange,
  SemesterRow,
} from '../../lib/semesterHelpers';
import ModalDialog from '../../components/ui/ModalDialog';
import { LoadingSkeleton } from '../../components/ui/FeedbackStates';
import {
  AttendanceTrendChart,
  SubjectPerformanceList,
  type AttendanceTrendPoint,
  type SubjectMetricRow,
} from '../../components/hod/HodCharts';
import {
  HodNotificationPopover,
  type HodNotificationItem,
} from '../../components/hod/HodNotificationPopover';
import { NeonDonutCard, SegmentedNeonRing } from '../../components/ui/NeonCharts';

type OverviewTab = 'TRENDS' | 'LECTURES' | 'PRACTICALS' | 'PROGRESS';
type PeriodTab = 'CLASS' | 'DAY' | 'WEEK' | 'MONTH' | 'SEMESTER';
type DefaulterTab = 'CLASS' | 'SUBJECT' | 'WEEK';

interface StudentRow {
  id: string;
  roll_no: string;
  name: string;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  attendance_percentage: number;
  is_defaulter: boolean;
}

interface FacultyRow {
  id: string;
  name: string;
  email?: string;
  department: string | null;
}

interface LectureSessionRow {
  id: string;
  faculty_id: string | null;
  subject_name: string;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  lecture_date: string;
  start_time?: string;
  end_time?: string;
}

interface LectureRecordRow {
  session_id: string;
  student_id: string;
  status: 'PRESENT' | 'ABSENT';
}

interface PracticalRow {
  id: string;
  faculty_id?: string | null;
  title?: string;
  subject_name: string;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  practical_date: string;
}

interface TimetableRow {
  id: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
  subject_name: string;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  faculty_id: string | null;
  faculty?: { name?: string } | { name?: string }[] | null;
  classroom?: { name?: string } | { name?: string }[] | null;
}

interface CorrectionRow {
  id: string;
  original_status: 'PRESENT' | 'ABSENT';
  requested_status: 'PRESENT' | 'ABSENT';
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  created_at: string;
  faculty?: { name?: string; department?: string | null } | { name?: string; department?: string | null }[] | null;
  student?: { roll_no?: string; name?: string; branch?: string | null } | { roll_no?: string; name?: string; branch?: string | null }[] | null;
  session?: {
    year?: string;
    semester?: string;
    branch?: string;
    class_name?: string;
    subject_name?: string;
    lecture_date?: string;
    start_time?: string;
  } | {
    year?: string;
    semester?: string;
    branch?: string;
    class_name?: string;
    subject_name?: string;
    lecture_date?: string;
    start_time?: string;
  }[] | null;
}

interface SubjectAllocationRow {
  id: string;
  faculty_id: string;
  subject_name: string;
  subject_code: string | null;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  faculty?: { name?: string } | { name?: string }[] | null;
}

interface AnnouncementRow {
  id: string;
  title: string;
  content: string;
  year: string | null;
  branch: string | null;
  semester: string | null;
  class_name: string | null;
  is_published: boolean;
  created_at: string;
}

interface ActivityRow {
  id: string;
  title: string;
  description: string | null;
  activity_date: string;
  event_time: string | null;
  speaker_name: string | null;
  target_branch: string | null;
  target_class: string | null;
}

interface LabStatusRow {
  id: string;
  lab_id: string;
  working_systems: number;
  non_working_systems: number;
  internet_status: 'ONLINE' | 'OFFLINE' | 'INTERMITTENT';
  live_status: 'OPERATIONAL' | 'MAINTENANCE' | 'CLOSED';
  status_date: string;
  updated_at: string;
  lab?: { name?: string; department?: string | null } | { name?: string; department?: string | null }[] | null;
}

interface FacultyDefaulterRow {
  id: string;
  faculty_id: string;
  reason: string;
  report_date: string;
  period_type: string;
  faculty?: { department?: string | null } | { department?: string | null }[] | null;
}

interface InfrastructureRow {
  id: string;
  department: string | null;
}

type QueryKey =
  | 'classrooms'
  | 'labs'
  | 'students'
  | 'faculty'
  | 'lectures'
  | 'records'
  | 'practicals'
  | 'timetables'
  | 'corrections'
  | 'subjectAllocations'
  | 'announcements'
  | 'activities'
  | 'labLogs'
  | 'facultyDefaulters';

function normalizeKey(value?: string | null): string {
  return (value ?? '').trim().toLowerCase();
}

function matchesBranch(value?: string | null, target?: string | null): boolean {
  const a = normalizeKey(value);
  const b = normalizeKey(target);
  return Boolean(a && b && a === b);
}

interface PostgrestErrorLike {
  message?: string;
  code?: string;
}

interface PostgrestListResult<T> {
  data: T[] | null;
  error: PostgrestErrorLike | null;
}

const POSTGREST_PAGE_SIZE = 1000;

/** Fetches every matching row using range pagination to avoid PostgREST's 1000-row cap. */
async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PostgrestListResult<T>>,
  pageSize = POSTGREST_PAGE_SIZE
): Promise<{ data: T[]; error: PostgrestErrorLike | null }> {
  const rows: T[] = [];
  let from = 0;
  while (true) {
    const to = from + pageSize - 1;
    const res = await fetchPage(from, to);
    if (res.error) {
      return { data: rows, error: res.error };
    }
    const batch = res.data ?? [];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }
  return { data: rows, error: null };
}

/** Fetches rows for large ID sets in safe URL-sized batches with full pagination per batch. */
async function fetchByIdsChunked<T>(
  ids: string[],
  fetchChunkPage: (chunk: string[], from: number, to: number) => PromiseLike<PostgrestListResult<T>>,
  chunkSize = 50
): Promise<{ data: T[]; error: PostgrestErrorLike | null }> {
  if (ids.length === 0) return { data: [], error: null };
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const res = await fetchAllPages<T>((from, to) => fetchChunkPage(chunk, from, to));
    if (res.error) return { data: rows, error: res.error };
    rows.push(...res.data);
  }
  return { data: rows, error: null };
}

function isMissingColumnError(err: PostgrestErrorLike | null, column: string): boolean {
  if (!err) return false;
  return err.code === '42703' || (err.message ?? '').toLowerCase().includes(column.toLowerCase());
}

/** Fetches classrooms or labs with department scoping, falling back safely if department column is absent. */
async function fetchInfrastructureRows(
  table: 'classrooms' | 'labs',
  resolvedDept: string | null
): Promise<{ data: InfrastructureRow[]; error: PostgrestErrorLike | null }> {
  const withDeptRes = await fetchAllPages<InfrastructureRow>((from, to) =>
    supabase.from(table).select('id,department').order('id').range(from, to)
  );
  if (isMissingColumnError(withDeptRes.error, 'department')) {
    const fallbackRes = await fetchAllPages<{ id: string }>((from, to) =>
      supabase.from(table).select('id').order('id').range(from, to)
    );
    return {
      data: fallbackRes.data.map((r) => ({ id: r.id, department: null })),
      error: fallbackRes.error,
    };
  }
  if (withDeptRes.error) return { data: [], error: withDeptRes.error };
  const scoped = resolvedDept
    ? withDeptRes.data.filter((row) => !row.department || matchesBranch(row.department, resolvedDept))
    : withDeptRes.data;
  return { data: scoped, error: null };
}

function getRelName<T extends { name?: string }>(rel?: T | T[] | null): string | undefined {
  if (!rel) return undefined;
  return Array.isArray(rel) ? rel[0]?.name : rel.name;
}

function getRelSingle<T>(rel?: T | T[] | null): T | undefined {
  if (!rel) return undefined;
  return Array.isArray(rel) ? rel[0] : rel;
}

function getIsoWeekLabel(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(d);
  monday.setDate(diff);
  return `Week of ${monday.toISOString().slice(0, 10)}`;
}

function getMonthLabel(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short' });
}

function groupCount<T>(items: T[], getKey: (item: T) => string): { label: string; count: number }[] {
  const map = new Map<string, number>();
  items.forEach((item) => {
    const k = getKey(item) || 'Unspecified';
    map.set(k, (map.get(k) ?? 0) + 1);
  });
  return Array.from(map.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const HodDashboard: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queryErrors, setQueryErrors] = useState<Partial<Record<QueryKey, string>>>({});

  // HOD Profile & Department Context
  const [hodName, setHodName] = useState<string | null>(null);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const hodDept = hodScope && !hodScope.invalid ? hodScope.branchName : null;
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [attendanceThreshold, setAttendanceThreshold] = useState<number>(75);

  // Core Data
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [classrooms, setClassrooms] = useState<InfrastructureRow[]>([]);
  const [labs, setLabs] = useState<InfrastructureRow[]>([]);
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [faculty, setFaculty] = useState<FacultyRow[]>([]);
  const [lectures, setLectures] = useState<LectureSessionRow[]>([]);
  const [lectureRecords, setLectureRecords] = useState<LectureRecordRow[]>([]);
  const [practicals, setPracticals] = useState<PracticalRow[]>([]);

  // Operational Department Data
  const [timetables, setTimetables] = useState<TimetableRow[]>([]);
  const [corrections, setCorrections] = useState<CorrectionRow[]>([]);
  const [subjectAllocations, setSubjectAllocations] = useState<SubjectAllocationRow[]>([]);
  const [announcements, setAnnouncements] = useState<AnnouncementRow[]>([]);
  const [activities, setActivities] = useState<ActivityRow[]>([]);
  const [labLogs, setLabLogs] = useState<LabStatusRow[]>([]);
  interface HodServerMetrics {
    total_marked_records: number;
    total_present_records: number;
    attendance_pct: number | null;
    trend_points: Array<{
      date: string;
      sessions_count: number;
      present_count: number;
      total_count: number;
    }>;
    subject_counts: Array<{
      subject_name: string;
      present_count: number;
      total_count: number;
    }>;
    student_counts: Array<{
      student_id: string;
      present_count: number;
      total_count: number;
    }>;
    student_subject_counts: Array<{
      student_id: string;
      subject_name: string;
      latest_date: string;
      present_count: number;
      total_count: number;
    }>;
  }

  const [facultyDefaulters, setFacultyDefaulters] = useState<FacultyDefaulterRow[]>([]);
  const [serverMetricsMode, setServerMetricsMode] = useState(false);
  const [serverAgg, setServerAgg] = useState<HodServerMetrics | null>(null);

  // Common Filters
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  // Analytics Tabs & Modals
  const [overviewTab, setOverviewTab] = useState<OverviewTab>('TRENDS');
  const [lectureTab, setLectureTab] = useState<PeriodTab>('CLASS');
  const [practicalTab, setPracticalTab] = useState<PeriodTab>('CLASS');
  const [defaulterTab, setDefaulterTab] = useState<DefaulterTab>('CLASS');
  const [showDefaulterModal, setShowDefaulterModal] = useState(false);

  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const todayWeekday = useMemo(
    () => new Date().toLocaleDateString('en-US', { weekday: 'long' }),
    []
  );
  const todayFormatted = useMemo(
    () =>
      new Date().toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }),
    []
  );

  const loadSeqRef = useRef(0);
  const skipNextServerMetricsRef = useRef(false);
  const filtersRef = useRef({ yearFilter, semesterFilter, classFilter, startDate, endDate });
  filtersRef.current = { yearFilter, semesterFilter, classFilter, startDate, endDate };

  const loadAnalytics = useCallback(async (isManualRefresh = false) => {
    const seq = ++loadSeqRef.current;
    if (isManualRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    setQueryErrors({});

    // 1. Fetch cached reference datasets in parallel, then resolve HOD scope (cached per-user 60s)
    const [bRes, campusCfg, semRes] = await Promise.all([
      fetchBranchesSafe(isManualRefresh),
      fetchCampusSettingsSafe(isManualRefresh),
      fetchSemestersSafe(isManualRefresh),
    ]);
    if (seq !== loadSeqRef.current) return;
    const branchList = bRes.data;
    setBranches(branchList);
    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);

    const scope = await getCurrentHodScope(branchList, isManualRefresh);
    if (seq !== loadSeqRef.current) return;
    setHodScope(scope);

    const metaName =
      typeof user?.user_metadata?.name === 'string' && user.user_metadata.name.trim()
        ? user.user_metadata.name.trim()
        : null;
    const resolvedName = scope.hodName?.trim() || metaName || null;
    const resolvedDept = !scope.invalid ? scope.branchName : null;

    const resolvedThreshold = campusCfg.attendanceThreshold;

    setHodName(resolvedName);
    setAttendanceThreshold(resolvedThreshold);

    if (scope.invalid || !resolvedDept) {
      setError(
        scope.error ||
        'Department assignment was not found on your HOD profile. Contact Admin before continuing.'
      );
      setClassrooms([]);
      setLabs([]);
      setStudents([]);
      setFaculty([]);
      setLectures([]);
      setLectureRecords([]);
      setPracticals([]);
      setTimetables([]);
      setCorrections([]);
      setSubjectAllocations([]);
      setAnnouncements([]);
      setActivities([]);
      setLabLogs([]);
      setFacultyDefaulters([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    // 2. Fetch branch-scoped datasets with complete pagination (plus strict client-side Course+Branch matching)
    const allowedIds = scope.isGroupHod ? (scope.assignedBranches ?? []).map((b) => b.id).filter(Boolean) : [];
    const safeGroupIds = allowedIds.length > 0 ? allowedIds : ['00000000-0000-0000-0000-000000000000'];

    const [
      crRes,
      labRes,
      stuRes,
      facRes,
      lecRes,
      pracRes,
      ttRes,
      corrRes,
      saRes,
      annRes,
      actRes,
      facDefRes,
    ] = await Promise.all([
      fetchAllPages<any>((from, to) => {
        let q = supabase.from('classrooms').select('id,name,department,branch_id,academic_level');
        q = scope.isGroupHod ? q.in('branch_id', safeGroupIds) : q.ilike('department', resolvedDept);
        return q.order('name').order('id').range(from, to);
      }),
      fetchAllPages<any>((from, to) => {
        let q = supabase.from('labs').select('id,name,department,branch_id,academic_level');
        q = scope.isGroupHod ? q.in('branch_id', safeGroupIds) : q.ilike('department', resolvedDept);
        return q.order('name').order('id').range(from, to);
      }),
      fetchAllPages<StudentRow>((from, to) => {
        let q = supabase
          .from('students')
          .select('id,roll_no,name,year,branch,branch_id,academic_level,semester,class_name,attendance_percentage,is_defaulter');
        q = scope.isGroupHod ? q.in('branch_id', safeGroupIds) : q.ilike('branch', resolvedDept);
        return q.order('roll_no').order('id').range(from, to);
      }),
      fetchHodBranchFaculty(scope, branchList),
      fetchAllPages<LectureSessionRow>((from, to) => {
        let q = supabase
          .from('theory_attendance_sessions')
          .select('id,faculty_id,subject_name,year,branch,branch_id,academic_level,semester,class_name,lecture_date,start_time,end_time');
        q = scope.isGroupHod ? q.in('branch_id', safeGroupIds) : q.ilike('branch', resolvedDept);
        return q.order('lecture_date', { ascending: false }).order('id', { ascending: false }).range(from, to);
      }),
      fetchAllPages<PracticalRow>((from, to) => {
        let q = supabase
          .from('practicals')
          .select('id,faculty_id,title,subject_name,year,branch,branch_id,academic_level,semester,class_name,practical_date');
        q = scope.isGroupHod ? q.in('branch_id', safeGroupIds) : q.ilike('branch', resolvedDept);
        return q.order('practical_date', { ascending: false }).order('id', { ascending: false }).range(from, to);
      }),
      fetchAllPages<TimetableRow>((from, to) => {
        let q = supabase
          .from('timetables')
          .select(
            'id,day_of_week,start_time,end_time,subject_name,year,branch,branch_id,academic_level,semester,class_name,faculty_id,faculty:faculty_id(name),classroom:classroom_id(name)'
          );
        q = scope.isGroupHod ? q.in('branch_id', safeGroupIds) : q.ilike('branch', resolvedDept);
        return q.order('start_time').order('id').range(from, to);
      }),
      fetchAllPages<CorrectionRow>((from, to) =>
        supabase
          .from('attendance_correction_requests')
          .select(
            'id,original_status,requested_status,reason,status,created_at,faculty:faculty_id(name,department,branch_id,academic_level),student:student_id(roll_no,name,branch,branch_id,academic_level),session:session_id(year,semester,branch,branch_id,academic_level,class_name,subject_name,lecture_date,start_time)'
          )
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      ),
      scope.isGroupHod
        ? fetchActiveSubjectAllocationsSafe({})
        : fetchActiveSubjectAllocationsSafe({ branchName: resolvedDept }),
      fetchAllPages<AnnouncementRow>((from, to) =>
        supabase
          .from('announcements')
          .select('id,title,content,year,branch,branch_id,academic_level,semester,class_name,is_published,created_at')
          .eq('is_published', true)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      ),
      fetchAllPages<ActivityRow>((from, to) =>
        supabase
          .from('activities')
          .select('id,title,description,activity_date,event_time,speaker_name,target_branch,branch_id,academic_level,target_class')
          .order('activity_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      ),
      fetchAllPages<FacultyDefaulterRow>((from, to) =>
        supabase
          .from('faculty_defaulters')
          .select('id,faculty_id,reason,report_date,period_type,branch,branch_id,academic_level,faculty:faculty_id(department,branch_id,academic_level)')
          .order('report_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      ),
    ]);

    const scopedLectures = lecRes.error
      ? []
      : lecRes.data.filter((l) => matchesHodRecordScope(l as any, scope, branchList));
    const scopedLabs = labRes.error
      ? []
      : labRes.data.filter((l: any) => matchesHodRecordScope(l, scope, branchList));

    // 3. Fetch dependent attendance records and lab logs strictly for scoped session/lab IDs
    const deptSessionIds = scopedLectures.map((l) => l.id);
    const deptLabIds = scopedLabs.map((l: any) => l.id);

    const activeFilters = filtersRef.current;
    const [metricsRpcRes, labLogRes] = await Promise.all([
      supabase.rpc('get_hod_dashboard_metrics', {
        p_branch_id: scope.branchId ?? null,
        p_academic_level: scope.academicLevel ?? null,
        p_year: activeFilters.yearFilter || null,
        p_semester: activeFilters.semesterFilter || null,
        p_class: activeFilters.classFilter || null,
        p_date_from: activeFilters.startDate || null,
        p_date_to: activeFilters.endDate || null,
      }),
      labRes.error
        ? Promise.resolve({ data: [] as LabStatusRow[], error: labRes.error })
        : resolvedDept
          ? deptLabIds.length === 0
            ? Promise.resolve({ data: [] as LabStatusRow[], error: null })
            : fetchByIdsChunked<LabStatusRow>(deptLabIds, (chunk, from, to) =>
              supabase
                .from('lab_status_logs')
                .select(
                  'id,lab_id,working_systems,non_working_systems,internet_status,live_status,status_date,updated_at,lab:lab_id(name,department)'
                )
                .in('lab_id', chunk)
                .order('updated_at', { ascending: false })
                .order('id', { ascending: false })
                .range(from, to)
            )
          : fetchAllPages<LabStatusRow>((from, to) =>
            supabase
              .from('lab_status_logs')
              .select(
                'id,lab_id,working_systems,non_working_systems,internet_status,live_status,status_date,updated_at,lab:lab_id(name,department)'
              )
              .order('updated_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to)
          ),
    ]);

    let recRes: { data: LectureRecordRow[]; error: PostgrestErrorLike | null } = {
      data: [],
      error: null,
    };

    if (seq !== loadSeqRef.current) return;
    if (!metricsRpcRes.error && metricsRpcRes.data && typeof metricsRpcRes.data === 'object') {
      setServerMetricsMode((prev) => {
        if (!prev) skipNextServerMetricsRef.current = true;
        return true;
      });
      setServerAgg(metricsRpcRes.data as HodServerMetrics);
    } else if (lecRes.error) {
      skipNextServerMetricsRef.current = false;
      setServerMetricsMode(false);
      setServerAgg(null);
      recRes = { data: [], error: lecRes.error };
    } else if (isMissingRpcError(metricsRpcRes.error, 'get_hod_dashboard_metrics')) {
      skipNextServerMetricsRef.current = false;
      setServerMetricsMode(false);
      setServerAgg(null);
      recRes = await fetchByIdsChunked<LectureRecordRow>(deptSessionIds, (chunk, from, to) =>
        supabase
          .from('theory_attendance_records')
          .select('session_id,student_id,status')
          .in('session_id', chunk)
          .order('session_id')
          .order('student_id')
          .range(from, to)
      );
      if (seq !== loadSeqRef.current) return;
    } else {
      skipNextServerMetricsRef.current = false;
      setServerMetricsMode(false);
      setServerAgg(null);
    }

    const nextErrors: Partial<Record<QueryKey, string>> = {};
    const recordError = (key: QueryKey, err: PostgrestErrorLike | string | null) => {
      if (err) {
        nextErrors[key] =
          typeof err === 'string'
            ? err
            : sanitizeErrorMessage(err, 'Failed to load data from database.');
      }
    };

    recordError('classrooms', crRes.error);
    recordError('labs', labRes.error);
    recordError('students', stuRes.error);
    recordError('faculty', facRes.error);
    recordError('lectures', lecRes.error);
    recordError('records', recRes.error);
    recordError('practicals', pracRes.error);
    recordError('timetables', ttRes.error);
    recordError('corrections', corrRes.error);
    recordError('subjectAllocations', saRes.error);
    recordError('announcements', annRes.error);
    recordError('activities', actRes.error);
    recordError('labLogs', labLogRes.error);
    recordError('facultyDefaulters', facDefRes.error);

    setQueryErrors(nextErrors);

    const coreKeys: QueryKey[] = ['students', 'faculty', 'lectures', 'records', 'practicals'];
    if (coreKeys.every((k) => Boolean(nextErrors[k]))) {
      setError(nextErrors.students ?? 'Unable to load department analytics.');
    }

    setClassrooms(crRes.error ? [] : crRes.data.filter((c: any) => matchesHodRecordScope(c, scope, branchList)));
    setLabs(scopedLabs);
    setStudents(stuRes.error ? [] : stuRes.data.filter((s) => matchesHodRecordScope(s as any, scope, branchList)));
    const scopedFaculty: FacultyRow[] = facRes.error
      ? []
      : facRes.faculty.map((f) => ({
        id: f.id,
        name: f.name,
        email: f.email,
        department: f.department ?? resolvedDept,
        branch_id: f.branch_id ?? null,
        academic_level: f.academic_level ?? null,
      }));
    setFaculty(scopedFaculty);
    const deptFacultyIds = new Set(scopedFaculty.map((f) => f.id));

    setLectures(scopedLectures);
    setLectureRecords(recRes.error ? [] : recRes.data);
    setPracticals(pracRes.error ? [] : pracRes.data.filter((p) => matchesHodRecordScope(p as any, scope, branchList)));
    setTimetables(ttRes.error ? [] : ttRes.data.filter((t) => matchesHodRecordScope(t as any, scope, branchList)));
    setSubjectAllocations(saRes.error ? [] : saRes.data.filter((sa) => matchesHodRecordScope(sa as any, scope, branchList)));
    setLabLogs(labLogRes.error ? [] : labLogRes.data);

    setCorrections(
      corrRes.error
        ? []
        : corrRes.data.filter((c) => {
          const sess = getRelSingle(c.session);
          const stu = getRelSingle(c.student);
          const fac = getRelSingle(c.faculty);
          const ref = sess ?? stu ?? fac;
          return ref ? matchesHodRecordScope(ref as any, scope, branchList) : false;
        })
    );

    setAnnouncements(
      annRes.error
        ? []
        : annRes.data.filter((a) => !a.branch || matchesHodRecordScope(a as any, scope, branchList))
    );

    setActivities(
      actRes.error
        ? []
        : actRes.data.filter(
          (a) => !a.target_branch || matchesHodRecordScope(a as any, scope, branchList)
        )
    );

    setFacultyDefaulters(
      facDefRes.error
        ? []
        : facDefRes.data.filter((d) => {
          const facObj = getRelSingle(d.faculty);
          return (facObj && matchesHodRecordScope(facObj as any, scope, branchList)) || deptFacultyIds.has(d.faculty_id);
        })
    );

    setLoading(false);
    setRefreshing(false);
  }, [user?.email, user?.user_metadata]);

  useEffect(() => {
    if (role === 'HOD') loadAnalytics(false);
  }, [role, loadAnalytics]);

  useEffect(() => {
    if (role !== 'HOD' || !serverMetricsMode) return;
    if (skipNextServerMetricsRef.current) {
      skipNextServerMetricsRef.current = false;
      return;
    }
    let active = true;
    const targetBranchId = hodScope?.isGroupHod
      ? (branchFilter || null)
      : (hodScope?.branchId ?? null);
    const targetLevel = hodScope?.isGroupHod
      ? (branchFilter ? (hodScope.assignedBranches?.find((b) => b.id === branchFilter)?.academic_level ?? null) : null)
      : (hodScope?.academicLevel ?? null);
    const timer = window.setTimeout(async () => {
      const { data: rpcData, error: rpcErr } = await supabase.rpc('get_hod_dashboard_metrics', {
        p_branch_id: targetBranchId,
        p_academic_level: targetLevel,
        p_year: yearFilter || null,
        p_semester: semesterFilter || null,
        p_class: classFilter || null,
        p_date_from: startDate || null,
        p_date_to: endDate || null,
      });
      if (active && !rpcErr && rpcData && typeof rpcData === 'object') {
        setServerAgg(rpcData as HodServerMetrics);
      }
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [role, serverMetricsMode, hodScope?.isGroupHod, hodScope?.branchId, hodScope?.academicLevel, hodScope?.assignedBranches, branchFilter, yearFilter, semesterFilter, classFilter, startDate, endDate]);

  // Filter options derived strictly from live database rows
  const yearOptions = useMemo(
    () =>
      [
        ...new Set(
          [
            ...students.map((s) => s.year?.trim()),
            ...lectures.map((l) => l.year?.trim()),
            ...practicals.map((p) => p.year?.trim()),
            ...subjectAllocations.map((sa) => sa.year?.trim()),
            ...timetables.map((t) => t.year?.trim()),
          ].filter((v): v is string => Boolean(v))
        ),
      ].sort(),
    [students, lectures, practicals, subjectAllocations, timetables]
  );

  const existingSemesterValues = useMemo(
    () => [
      ...students.filter((s) => matchesYearFilter(s.year, yearFilter)).map((s) => s.semester?.trim()),
      ...lectures.filter((l) => matchesYearFilter(l.year, yearFilter)).map((l) => l.semester?.trim()),
      ...practicals.filter((p) => matchesYearFilter(p.year, yearFilter)).map((p) => p.semester?.trim()),
      ...subjectAllocations.filter((sa) => matchesYearFilter(sa.year, yearFilter)).map((sa) => sa.semester?.trim()),
      ...timetables.filter((t) => matchesYearFilter(t.year, yearFilter)).map((t) => t.semester?.trim()),
    ],
    [students, lectures, practicals, subjectAllocations, timetables, yearFilter]
  );

  const branchOptions = useMemo(
    () =>
      [
        ...new Set(
          [
            ...students.map((s) => s.branch?.trim()),
            ...lectures.map((l) => l.branch?.trim()),
            ...practicals.map((p) => p.branch?.trim()),
            ...subjectAllocations.map((sa) => sa.branch?.trim()),
            ...timetables.map((t) => t.branch?.trim()),
          ].filter((v): v is string => Boolean(v))
        ),
      ].sort(),
    [students, lectures, practicals, subjectAllocations, timetables]
  );

  const classOptions = useMemo(
    () =>
      [
        ...new Set(
          [
            ...students.map((s) => s.class_name?.trim()),
            ...lectures.map((l) => l.class_name?.trim()),
            ...practicals.map((p) => p.class_name?.trim()),
            ...subjectAllocations.map((sa) => sa.class_name?.trim()),
            ...timetables.map((t) => t.class_name?.trim()),
          ].filter((v): v is string => Boolean(v))
        ),
      ].sort(),
    [students, lectures, practicals, subjectAllocations, timetables]
  );

  const effectiveScope = useMemo<HodBranchScope | null>(() => {
    if (!hodScope) return null;
    if (hodScope.isGroupHod && branchFilter) {
      return { ...hodScope, activeBranchId: branchFilter };
    }
    return hodScope;
  }, [hodScope, branchFilter]);

  const rowMatchesScope = useCallback(
    (row: any) => {
      if (!effectiveScope) return true;
      return matchesHodRecordScope(row, effectiveScope, branches);
    },
    [effectiveScope, branches]
  );

  // Scoped Infrastructure Counts
  const filteredClassroomsCount = useMemo(() => {
    if (effectiveScope?.isGroupHod) {
      return classrooms.filter((c) => rowMatchesScope(c)).length;
    }
    const scopeBranch = branchFilter || hodDept || '';
    if (!scopeBranch) return classrooms.length;
    return classrooms.filter((c) => !c.department || matchesBranch(c.department, scopeBranch)).length;
  }, [classrooms, branchFilter, hodDept, effectiveScope?.isGroupHod, rowMatchesScope]);

  const filteredLabsCount = useMemo(() => {
    if (effectiveScope?.isGroupHod) {
      return labs.filter((l) => rowMatchesScope(l)).length;
    }
    const scopeBranch = branchFilter || hodDept || '';
    if (!scopeBranch) return labs.length;
    return labs.filter((l) => !l.department || matchesBranch(l.department, scopeBranch)).length;
  }, [labs, branchFilter, hodDept, effectiveScope?.isGroupHod, rowMatchesScope]);

  // Filtered Datasets
  const filteredStudents = useMemo(() => {
    return students.filter((s) => {
      if (effectiveScope?.isGroupHod && !rowMatchesScope(s)) return false;
      if (yearFilter && !matchesYearFilter(s.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(s.semester, semesterFilter)) return false;
      if (!effectiveScope?.isGroupHod && branchFilter && !matchesBranch(s.branch, branchFilter)) return false;
      if (classFilter && !matchesBranch(s.class_name, classFilter)) return false;
      return true;
    });
  }, [students, yearFilter, semesterFilter, branchFilter, classFilter, effectiveScope?.isGroupHod, rowMatchesScope]);

  const filteredFaculty = useMemo(() => {
    if (effectiveScope?.isGroupHod) {
      if (!branchFilter) return faculty;
      return faculty.filter((f) => rowMatchesScope(f));
    }
    const branchScope = branchFilter || hodDept || '';
    if (!branchScope) return faculty;
    return faculty.filter((f) => Boolean(f.department && matchesBranch(f.department, branchScope)));
  }, [faculty, branchFilter, hodDept, effectiveScope?.isGroupHod, rowMatchesScope]);

  const filteredLectures = useMemo(() => {
    return lectures.filter((l) => {
      if (effectiveScope?.isGroupHod && !rowMatchesScope(l)) return false;
      if (yearFilter && !matchesYearFilter(l.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(l.semester, semesterFilter)) return false;
      if (!effectiveScope?.isGroupHod && branchFilter && !matchesBranch(l.branch, branchFilter)) return false;
      if (classFilter && !matchesBranch(l.class_name, classFilter)) return false;
      if (startDate && l.lecture_date < startDate) return false;
      if (endDate && l.lecture_date > endDate) return false;
      return true;
    });
  }, [lectures, yearFilter, semesterFilter, branchFilter, classFilter, startDate, endDate, effectiveScope?.isGroupHod, rowMatchesScope]);

  const filteredPracticals = useMemo(() => {
    return practicals.filter((p) => {
      if (effectiveScope?.isGroupHod && !rowMatchesScope(p)) return false;
      if (yearFilter && !matchesYearFilter(p.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(p.semester, semesterFilter)) return false;
      if (!effectiveScope?.isGroupHod && branchFilter && !matchesBranch(p.branch, branchFilter)) return false;
      if (classFilter && !matchesBranch(p.class_name, classFilter)) return false;
      if (startDate && p.practical_date < startDate) return false;
      if (endDate && p.practical_date > endDate) return false;
      return true;
    });
  }, [practicals, yearFilter, semesterFilter, branchFilter, classFilter, startDate, endDate, effectiveScope?.isGroupHod, rowMatchesScope]);

  const filteredTimetables = useMemo(() => {
    return timetables.filter((t) => {
      if (effectiveScope?.isGroupHod && !rowMatchesScope(t)) return false;
      if (yearFilter && !matchesYearFilter(t.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(t.semester, semesterFilter)) return false;
      if (!effectiveScope?.isGroupHod && branchFilter && !matchesBranch(t.branch, branchFilter)) return false;
      if (classFilter && !matchesBranch(t.class_name, classFilter)) return false;
      return true;
    });
  }, [timetables, yearFilter, semesterFilter, branchFilter, classFilter, effectiveScope?.isGroupHod, rowMatchesScope]);

  const filteredSubjectAllocations = useMemo(() => {
    return subjectAllocations.filter((sa) => {
      if (effectiveScope?.isGroupHod && !rowMatchesScope(sa)) return false;
      if (yearFilter && !matchesYearFilter(sa.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(sa.semester, semesterFilter)) return false;
      if (!effectiveScope?.isGroupHod && branchFilter && !matchesBranch(sa.branch, branchFilter)) return false;
      if (classFilter && !matchesBranch(sa.class_name, classFilter)) return false;
      return true;
    });
  }, [subjectAllocations, yearFilter, semesterFilter, branchFilter, classFilter, effectiveScope?.isGroupHod, rowMatchesScope]);

  const filteredAnnouncements = useMemo(() => {
    const scopeBranch = branchFilter || hodDept || '';
    return announcements.filter((a) => {
      if (!a.is_published) return false;
      if (effectiveScope?.isGroupHod) {
        if (!rowMatchesScope(a)) return false;
      } else if (scopeBranch && a.branch && !matchesBranch(a.branch, scopeBranch)) return false;
      if (yearFilter && !matchesYearFilter(a.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(a.semester, semesterFilter)) return false;
      if (classFilter && a.class_name && !matchesBranch(a.class_name, classFilter)) return false;
      return true;
    });
  }, [announcements, branchFilter, hodDept, yearFilter, semesterFilter, classFilter, effectiveScope?.isGroupHod, rowMatchesScope]);

  const filteredActivities = useMemo(() => {
    const scopeBranch = branchFilter || hodDept || '';
    return activities.filter((a) => {
      if (effectiveScope?.isGroupHod) {
        if (!rowMatchesScope(a)) return false;
      } else if (scopeBranch && a.target_branch && !matchesBranch(a.target_branch, scopeBranch)) return false;
      if (classFilter && a.target_class && !matchesBranch(a.target_class, classFilter)) return false;
      if (startDate && a.activity_date < startDate) return false;
      if (endDate && a.activity_date > endDate) return false;
      return true;
    });
  }, [activities, branchFilter, hodDept, classFilter, startDate, endDate, effectiveScope?.isGroupHod, rowMatchesScope]);

  // Derived Today's Scheduled vs Conducted Lectures + Pending Attendance
  const todayScheduledLectures = useMemo(
    () => filteredTimetables.filter((t) => normalizeKey(t.day_of_week) === normalizeKey(todayWeekday)),
    [filteredTimetables, todayWeekday]
  );

  const todayConductedLectures = useMemo(
    () =>
      lectures.filter((l) => {
        if (l.lecture_date !== todayIso) return false;
        if (yearFilter && !matchesYearFilter(l.year, yearFilter)) return false;
        if (semesterFilter && !matchesSemesterFilter(l.semester, semesterFilter)) return false;
        if (branchFilter && !matchesBranch(l.branch, branchFilter)) return false;
        if (classFilter && !matchesBranch(l.class_name, classFilter)) return false;
        return true;
      }),
    [lectures, todayIso, yearFilter, semesterFilter, branchFilter, classFilter]
  );

  const pendingTodayLectures = useMemo(() => {
    const usedSessionIds = new Set<string>();
    const matchesSlot = (t: TimetableRow, l: LectureSessionRow) =>
      matchesBranch(l.branch, t.branch) &&
      matchesSemesterFilter(l.semester, t.semester) &&
      normalizeKey(l.class_name) === normalizeKey(t.class_name) &&
      normalizeKey(l.subject_name) === normalizeKey(t.subject_name) &&
      (!t.year || !l.year || matchesYearFilter(l.year, t.year));

    const remainingSlots: TimetableRow[] = [];
    todayScheduledLectures.forEach((t) => {
      const slotStart = (t.start_time ?? '').slice(0, 5);
      const exactMatch = todayConductedLectures.find(
        (l) =>
          !usedSessionIds.has(l.id) &&
          matchesSlot(t, l) &&
          Boolean(slotStart) &&
          (l.start_time ?? '').slice(0, 5) === slotStart
      );
      if (exactMatch) {
        usedSessionIds.add(exactMatch.id);
      } else {
        remainingSlots.push(t);
      }
    });

    return remainingSlots.filter((t) => {
      const fallbackMatch = todayConductedLectures.find(
        (l) => !usedSessionIds.has(l.id) && matchesSlot(t, l)
      );
      if (fallbackMatch) {
        usedSessionIds.add(fallbackMatch.id);
        return false;
      }
      return true;
    });
  }, [todayScheduledLectures, todayConductedLectures]);

  // Pending Approvals (Attendance Correction Requests)
  const pendingCorrections = useMemo(() => {
    const scopeBranch = branchFilter || hodDept || '';
    return corrections.filter((c) => {
      if (c.status !== 'PENDING') return false;
      const sess = getRelSingle(c.session);
      const stu = getRelSingle(c.student);
      if (effectiveScope?.isGroupHod) {
        const ref = sess ?? stu;
        if (!ref || !rowMatchesScope(ref)) return false;
      } else {
        const fac = getRelSingle(c.faculty);
        const rowBranch = sess?.branch ?? stu?.branch ?? fac?.department;
        if (scopeBranch && rowBranch && !matchesBranch(rowBranch, scopeBranch)) return false;
        if (branchFilter && !rowBranch) return false;
      }
      if (yearFilter && !matchesYearFilter(sess?.year, yearFilter)) return false;
      if (semesterFilter && (!sess?.semester || !matchesSemesterFilter(sess.semester, semesterFilter))) return false;
      if (classFilter && (!sess?.class_name || !matchesBranch(sess.class_name, classFilter))) return false;
      return true;
    });
  }, [corrections, branchFilter, hodDept, yearFilter, semesterFilter, classFilter, effectiveScope?.isGroupHod, rowMatchesScope]);

  // Latest lab status per department lab -> identify maintenance/closed/offline alerts
  const latestLabStatuses = useMemo(() => {
    const scopeBranch = branchFilter || hodDept || '';
    const allowedLabIds = new Set(
      labs
        .filter((l) =>
          effectiveScope?.isGroupHod
            ? rowMatchesScope(l)
            : !scopeBranch || !l.department || matchesBranch(l.department, scopeBranch)
        )
        .map((l) => l.id)
    );
    const seen = new Set<string>();
    const latest: LabStatusRow[] = [];
    labLogs.forEach((log) => {
      if (labs.length > 0 && !allowedLabIds.has(log.lab_id)) return;
      if (!effectiveScope?.isGroupHod) {
        const labDept = getRelSingle(log.lab)?.department;
        if (scopeBranch && labDept && !matchesBranch(labDept, scopeBranch)) return;
      }
      if (!seen.has(log.lab_id)) {
        seen.add(log.lab_id);
        latest.push(log);
      }
    });
    return latest;
  }, [labLogs, labs, branchFilter, hodDept, effectiveScope?.isGroupHod, rowMatchesScope]);

  const flaggedLabAlerts = useMemo(
    () =>
      latestLabStatuses.filter(
        (l) => l.live_status !== 'OPERATIONAL' || l.internet_status === 'OFFLINE'
      ),
    [latestLabStatuses]
  );

  // Overall Attendance % (real marked attendance ratio when records exist; date-filter safe)
  const attendanceSummary = useMemo(() => {
    if (queryErrors.lectures || queryErrors.records || queryErrors.students) {
      return { pct: null as number | null, subtitle: 'Attendance data unavailable' };
    }
    if (serverMetricsMode && serverAgg) {
      const total = Number(serverAgg.total_marked_records ?? 0);
      const present = Number(serverAgg.total_present_records ?? 0);
      if (total > 0) {
        return {
          pct: Math.round((present / total) * 1000) / 10,
          subtitle: `${present}/${total} marked records`,
        };
      }
    } else {
      const sessionIds = new Set(filteredLectures.map((l) => l.id));
      const filteredStudentIds = new Set(filteredStudents.map((s) => s.id));
      let present = 0;
      let total = 0;
      lectureRecords.forEach((rec) => {
        if (sessionIds.has(rec.session_id) && filteredStudentIds.has(rec.student_id)) {
          total += 1;
          if (rec.status === 'PRESENT') present += 1;
        }
      });

      if (total > 0) {
        return {
          pct: Math.round((present / total) * 1000) / 10,
          subtitle: `${present}/${total} marked records`,
        };
      }
    }

    if (startDate || endDate) {
      return { pct: null as number | null, subtitle: 'No records in selected range' };
    }

    const hasStoredRosterHistory = filteredStudents.some(
      (s) => Number(s.attendance_percentage) < 100 || s.is_defaulter
    );
    if (filteredStudents.length > 0 && filteredLectures.length === 0 && hasStoredRosterHistory) {
      const avg =
        filteredStudents.reduce((sum, s) => sum + Number(s.attendance_percentage ?? 0), 0) /
        filteredStudents.length;
      return {
        pct: Math.round(avg * 10) / 10,
        subtitle: `Avg across ${filteredStudents.length} students`,
      };
    }

    return { pct: null as number | null, subtitle: 'No attendance records available' };
  }, [
    queryErrors.lectures,
    queryErrors.records,
    queryErrors.students,
    serverMetricsMode,
    serverAgg,
    filteredLectures,
    filteredStudents,
    lectureRecords,
    startDate,
    endDate,
  ]);

  // Attendance Trend Chart Points (grouped by active lecture date, sorted chronologically, last 12 active dates)
  const trendPoints: AttendanceTrendPoint[] = useMemo(() => {
    if (serverMetricsMode && serverAgg) {
      return (serverAgg.trend_points ?? [])
        .filter((v) => Number(v.total_count) > 0)
        .map((v) => {
          const d = new Date(`${v.date}T00:00:00`);
          const label = Number.isNaN(d.getTime())
            ? v.date
            : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
          const total = Number(v.total_count);
          const present = Number(v.present_count);
          return {
            date: v.date,
            label,
            attendancePct: Math.round((present / total) * 1000) / 10,
            sessionsCount: Number(v.sessions_count),
            presentCount: present,
            totalCount: total,
          };
        });
    }

    const studentSet = new Set(filteredStudents.map((s) => s.id));
    const sessById = new Map(filteredLectures.map((l) => [l.id, l]));
    const dateAgg = new Map<
      string,
      { sessions: Set<string>; present: number; total: number }
    >();

    filteredLectures.forEach((l) => {
      const cur = dateAgg.get(l.lecture_date) ?? {
        sessions: new Set<string>(),
        present: 0,
        total: 0,
      };
      cur.sessions.add(l.id);
      dateAgg.set(l.lecture_date, cur);
    });

    lectureRecords.forEach((rec) => {
      const sess = sessById.get(rec.session_id);
      if (!sess || !studentSet.has(rec.student_id)) return;
      const bucket = dateAgg.get(sess.lecture_date);
      if (!bucket) return;
      bucket.total += 1;
      if (rec.status === 'PRESENT') bucket.present += 1;
    });

    return Array.from(dateAgg.entries())
      .filter(([, v]) => v.total > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-12)
      .map(([date, v]) => {
        const d = new Date(`${date}T00:00:00`);
        const label = Number.isNaN(d.getTime())
          ? date
          : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        return {
          date,
          label,
          attendancePct: Math.round((v.present / v.total) * 1000) / 10,
          sessionsCount: v.sessions.size,
          presentCount: v.present,
          totalCount: v.total,
        };
      });
  }, [serverMetricsMode, serverAgg, filteredLectures, filteredStudents, lectureRecords]);

  // Subject-wise Performance Statistics (case/whitespace normalized across allocations, lectures, practicals)
  const subjectMetrics: SubjectMetricRow[] = useMemo(() => {
    const studentSet = new Set(filteredStudents.map((s) => s.id));
    const map = new Map<
      string,
      {
        displayName: string;
        facultyNames: Set<string>;
        lectures: number;
        practicals: number;
        present: number;
        total: number;
      }
    >();

    const ensure = (rawSubject: string) => {
      const cleaned = rawSubject.trim() || 'Unspecified';
      const key = normalizeKey(cleaned);
      const cur = map.get(key) ?? {
        displayName: cleaned,
        facultyNames: new Set<string>(),
        lectures: 0,
        practicals: 0,
        present: 0,
        total: 0,
      };
      map.set(key, cur);
      return cur;
    };

    filteredSubjectAllocations.forEach((sa) => {
      const cur = ensure(sa.subject_name);
      const fname = getRelName(sa.faculty);
      if (fname) cur.facultyNames.add(fname);
    });

    const facMap = new Map(faculty.map((f) => [f.id, f.name]));
    const sessSubjKeyMap = new Map<string, string>();
    filteredLectures.forEach((l) => {
      const subjKey = normalizeKey(l.subject_name) || 'unspecified';
      sessSubjKeyMap.set(l.id, subjKey);
      const cur = ensure(l.subject_name);
      cur.lectures += 1;
      if (l.faculty_id && facMap.get(l.faculty_id)) {
        cur.facultyNames.add(facMap.get(l.faculty_id)!);
      }
    });

    filteredPracticals.forEach((p) => {
      const cur = ensure(p.subject_name);
      cur.practicals += 1;
      if (p.faculty_id && facMap.get(p.faculty_id)) {
        cur.facultyNames.add(facMap.get(p.faculty_id)!);
      }
    });

    if (serverMetricsMode && serverAgg) {
      (serverAgg.subject_counts ?? []).forEach((sc) => {
        const cur = ensure(sc.subject_name);
        cur.total += Number(sc.total_count ?? 0);
        cur.present += Number(sc.present_count ?? 0);
      });
    } else {
      lectureRecords.forEach((rec) => {
        if (!studentSet.has(rec.student_id)) return;
        const subjKey = sessSubjKeyMap.get(rec.session_id);
        if (!subjKey) return;
        const cur = map.get(subjKey);
        if (!cur) return;
        cur.total += 1;
        if (rec.status === 'PRESENT') cur.present += 1;
      });
    }

    return Array.from(map.values())
      .map((data) => ({
        subject: data.displayName,
        facultyLabel:
          data.facultyNames.size > 0
            ? Array.from(data.facultyNames).slice(0, 2).join(', ')
            : 'Unassigned',
        lecturesCount: data.lectures,
        practicalsCount: data.practicals,
        attendancePct:
          data.total > 0 ? Math.round((data.present / data.total) * 1000) / 10 : null,
        recordsCount: data.total,
      }))
      .sort(
        (a, b) =>
          b.lecturesCount + b.practicalsCount - (a.lecturesCount + a.practicalsCount) ||
          a.subject.localeCompare(b.subject)
      );
  }, [serverMetricsMode, serverAgg, filteredSubjectAllocations, filteredLectures, filteredPracticals, lectureRecords, filteredStudents, faculty]);

  // Faculty Academic Activity Rows
  const facultyActivityRows = useMemo(() => {
    const subjByFac = new Map<string, Set<string>>();
    filteredSubjectAllocations.forEach((sa) => {
      const set = subjByFac.get(sa.faculty_id) ?? new Set<string>();
      set.add(normalizeKey(sa.subject_name));
      subjByFac.set(sa.faculty_id, set);
    });

    const lecByFac = new Map<string, number>();
    filteredLectures.forEach((l) => {
      if (l.faculty_id) lecByFac.set(l.faculty_id, (lecByFac.get(l.faculty_id) ?? 0) + 1);
    });

    const scopedFacIds = new Set(filteredFaculty.map((f) => f.id));
    const defByFac = new Map<string, number>();
    facultyDefaulters.forEach((d) => {
      if (!scopedFacIds.has(d.faculty_id)) return;
      if (startDate && d.report_date < startDate) return;
      if (endDate && d.report_date > endDate) return;
      defByFac.set(d.faculty_id, (defByFac.get(d.faculty_id) ?? 0) + 1);
    });

    return filteredFaculty
      .map((f) => ({
        id: f.id,
        name: f.name,
        department: f.department ?? '-',
        subjectCount: subjByFac.get(f.id)?.size ?? 0,
        lecturesCount: lecByFac.get(f.id) ?? 0,
        defaulterFlags: defByFac.get(f.id) ?? 0,
      }))
      .sort((a, b) => b.lecturesCount - a.lecturesCount || a.name.localeCompare(b.name));
  }, [filteredFaculty, filteredSubjectAllocations, filteredLectures, facultyDefaulters, startDate, endDate]);

  const allocatedFacultyCount = useMemo(
    () => facultyActivityRows.filter((f) => f.subjectCount > 0 || f.lecturesCount > 0).length,
    [facultyActivityRows]
  );

  // Per-student overall attendance aggregated from real marked session records in current filters
  const studentAttendanceById = useMemo(() => {
    const totals = new Map<string, { present: number; total: number }>();
    if (serverMetricsMode && serverAgg) {
      (serverAgg.student_counts ?? []).forEach((sc) => {
        if (sc.student_id) {
          totals.set(sc.student_id, {
            present: Number(sc.present_count ?? 0),
            total: Number(sc.total_count ?? 0),
          });
        }
      });
      return totals;
    }

    const sessionIds = new Set(filteredLectures.map((l) => l.id));
    const studentIds = new Set(filteredStudents.map((s) => s.id));
    lectureRecords.forEach((rec) => {
      if (!sessionIds.has(rec.session_id) || !studentIds.has(rec.student_id)) return;
      const cur = totals.get(rec.student_id) ?? { present: 0, total: 0 };
      cur.total += 1;
      if (rec.status === 'PRESENT') cur.present += 1;
      totals.set(rec.student_id, cur);
    });
    return totals;
  }, [serverMetricsMode, serverAgg, filteredLectures, filteredStudents, lectureRecords]);

  // Defaulter Students & Breakdown (synced with live theory_attendance_records + campus_settings threshold)
  const defaulterStudents = useMemo(() => {
    const hasDateFilter = Boolean(startDate || endDate);
    return filteredStudents.filter((s) => {
      const stats = studentAttendanceById.get(s.id);
      if (stats && stats.total > 0) {
        const livePct = (stats.present / stats.total) * 100;
        return livePct < attendanceThreshold || (!hasDateFilter && s.is_defaulter);
      }
      if (hasDateFilter) return false;
      return s.is_defaulter || Number(s.attendance_percentage) < attendanceThreshold;
    });
  }, [filteredStudents, studentAttendanceById, attendanceThreshold, startDate, endDate]);

  const regularStudentsCount = filteredStudents.length - defaulterStudents.length;

  const defaulterDetailRows = useMemo(() => {
    const filteredSessionMap = new Map(filteredLectures.map((l) => [l.id, l]));
    const studentMap = new Map(filteredStudents.map((s) => [s.id, s]));

    const agg = new Map<
      string,
      {
        student: StudentRow;
        subject: string;
        present: number;
        total: number;
        latestDate: string;
      }
    >();

    if (serverMetricsMode && serverAgg) {
      (serverAgg.student_subject_counts ?? []).forEach((ssc) => {
        const stu = studentMap.get(ssc.student_id);
        if (!stu) return;
        const subjDisplay = ssc.subject_name.trim() || 'Unspecified';
        const key = `${stu.id}::${normalizeKey(subjDisplay)}`;
        agg.set(key, {
          student: stu,
          subject: subjDisplay,
          present: Number(ssc.present_count ?? 0),
          total: Number(ssc.total_count ?? 0),
          latestDate: ssc.latest_date,
        });
      });
    } else {
      lectureRecords.forEach((rec) => {
        const sess = filteredSessionMap.get(rec.session_id);
        const stu = studentMap.get(rec.student_id);
        if (!sess || !stu) return;
        const subjDisplay = sess.subject_name.trim() || 'Unspecified';
        const key = `${stu.id}::${normalizeKey(subjDisplay)}`;
        const cur = agg.get(key) ?? {
          student: stu,
          subject: subjDisplay,
          present: 0,
          total: 0,
          latestDate: sess.lecture_date,
        };
        cur.total += 1;
        if (rec.status === 'PRESENT') cur.present += 1;
        if (sess.lecture_date > cur.latestDate) cur.latestDate = sess.lecture_date;
        agg.set(key, cur);
      });
    }

    const subjectRows: {
      studentId: string;
      name: string;
      roll_no: string;
      classLabel: string;
      subject: string;
      percentage: number;
      weekLabel: string;
    }[] = [];

    const studentsWithLowSubject = new Set<string>();
    agg.forEach((v) => {
      const pct = v.total > 0 ? Math.round((v.present / v.total) * 10000) / 100 : 100;
      if (pct < attendanceThreshold) {
        studentsWithLowSubject.add(v.student.id);
        subjectRows.push({
          studentId: v.student.id,
          name: v.student.name,
          roll_no: v.student.roll_no,
          classLabel: `${v.student.year} ${v.student.branch} ${v.student.class_name}`,
          subject: v.subject,
          percentage: pct,
          weekLabel: getIsoWeekLabel(v.latestDate),
        });
      }
    });

    defaulterStudents.forEach((s) => {
      if (!studentsWithLowSubject.has(s.id)) {
        const stats = studentAttendanceById.get(s.id);
        const overallPct =
          stats && stats.total > 0
            ? Math.round((stats.present / stats.total) * 10000) / 100
            : Number(s.attendance_percentage);
        subjectRows.push({
          studentId: s.id,
          name: s.name,
          roll_no: s.roll_no,
          classLabel: `${s.year} ${s.branch} ${s.class_name}`,
          subject: 'Overall',
          percentage: overallPct,
          weekLabel: 'Overall',
        });
      }
    });

    return subjectRows.sort((a, b) => a.percentage - b.percentage);
  }, [serverMetricsMode, serverAgg, filteredLectures, filteredStudents, lectureRecords, defaulterStudents, attendanceThreshold, studentAttendanceById]);

  // Period Breakdowns (Lectures & Practicals)
  const lectureBreakdown = useMemo(() => {
    switch (lectureTab) {
      case 'CLASS':
        return groupCount(filteredLectures, (l) => `${l.year} ${l.branch} ${l.class_name}`);
      case 'DAY':
        return groupCount(filteredLectures, (l) => l.lecture_date);
      case 'WEEK':
        return groupCount(filteredLectures, (l) => getIsoWeekLabel(l.lecture_date));
      case 'MONTH':
        return groupCount(filteredLectures, (l) => getMonthLabel(l.lecture_date));
      case 'SEMESTER':
        return groupCount(filteredLectures, (l) => formatSemesterLabel(l.semester, semesters, 'full'));
    }
  }, [filteredLectures, lectureTab, semesters]);

  const practicalBreakdown = useMemo(() => {
    switch (practicalTab) {
      case 'CLASS':
        return groupCount(filteredPracticals, (p) => `${p.year} ${p.branch} ${p.class_name}`);
      case 'DAY':
        return groupCount(filteredPracticals, (p) => p.practical_date);
      case 'WEEK':
        return groupCount(filteredPracticals, (p) => getIsoWeekLabel(p.practical_date));
      case 'MONTH':
        return groupCount(filteredPracticals, (p) => getMonthLabel(p.practical_date));
      case 'SEMESTER':
        return groupCount(filteredPracticals, (p) => formatSemesterLabel(p.semester, semesters, 'full'));
    }
  }, [filteredPracticals, practicalTab, semesters]);

  const defaulterBreakdown = useMemo(() => {
    switch (defaulterTab) {
      case 'CLASS':
        return groupCount(defaulterStudents, (s) => `${s.year} ${s.branch} ${s.class_name}`);
      case 'SUBJECT':
        return groupCount(defaulterDetailRows, (r) => r.subject);
      case 'WEEK':
        return groupCount(defaulterDetailRows, (r) => r.weekLabel);
    }
  }, [defaulterStudents, defaulterDetailRows, defaulterTab]);

  // Unified Real Notifications List
  const notificationItems: HodNotificationItem[] = useMemo(() => {
    const list: HodNotificationItem[] = [];
    if (!queryErrors.corrections && pendingCorrections.length > 0) {
      list.push({
        id: 'notif-corrections',
        category: 'APPROVAL',
        title: `${pendingCorrections.length} Pending Attendance Correction${pendingCorrections.length === 1 ? '' : 's'}`,
        detail: 'Faculty submitted correction requests waiting for HOD approval.',
        to: '/hod/attendance-corrections',
      });
    }
    if (!queryErrors.timetables && !queryErrors.lectures && pendingTodayLectures.length > 0) {
      list.push({
        id: 'notif-pending-today',
        category: 'ATTENDANCE',
        title: `${pendingTodayLectures.length} Unlogged Lecture${pendingTodayLectures.length === 1 ? '' : 's'} Today (${todayWeekday})`,
        detail: `${pendingTodayLectures[0].subject_name} (${pendingTodayLectures[0].branch} ${pendingTodayLectures[0].class_name}) has no attendance session yet.`,
        to: '/hod/timetable',
      });
    }
    if (!queryErrors.labLogs) {
      flaggedLabAlerts.forEach((lab) => {
        list.push({
          id: `notif-lab-${lab.id}`,
          category: 'LAB',
          title: `${getRelName(lab.lab) ?? 'Laboratory'} — ${lab.live_status}`,
          detail: `${lab.non_working_systems} non-working system(s) · Internet: ${lab.internet_status}`,
          to: '/hod/labs',
        });
      });
    }
    if (!queryErrors.students && !queryErrors.records && defaulterStudents.length > 0) {
      list.push({
        id: 'notif-defaulters',
        category: 'DEFAULTER',
        title: `${defaulterStudents.length} Defaulter Student${defaulterStudents.length === 1 ? '' : 's'} (< ${attendanceThreshold}%)`,
        detail: 'Click to inspect class-wise and subject-wise defaulter breakdown.',
        onAction: () => setShowDefaulterModal(true),
      });
    }
    return list;
  }, [
    queryErrors.corrections,
    queryErrors.timetables,
    queryErrors.lectures,
    queryErrors.labLogs,
    queryErrors.students,
    queryErrors.records,
    pendingCorrections.length,
    pendingTodayLectures,
    todayWeekday,
    flaggedLabAlerts,
    defaulterStudents.length,
    attendanceThreshold,
  ]);

  // Unified Recent Timeline (merged real Activities, Lecture Sessions & Practicals)
  const recentTimeline = useMemo(() => {
    const items: {
      id: string;
      kind: 'ACTIVITY' | 'LECTURE' | 'PRACTICAL';
      title: string;
      meta: string;
      date: string;
    }[] = [];

    filteredActivities.slice(0, 6).forEach((a) => {
      items.push({
        id: `act-${a.id}`,
        kind: 'ACTIVITY',
        title: a.title,
        meta:
          [a.speaker_name ? `Speaker: ${a.speaker_name}` : null, a.target_branch, a.target_class]
            .filter(Boolean)
            .join(' · ') || 'Department Activity',
        date: a.activity_date,
      });
    });

    filteredLectures.slice(0, 6).forEach((l) => {
      items.push({
        id: `lec-${l.id}`,
        kind: 'LECTURE',
        title: `${l.subject_name} Attendance Recorded`,
        meta: `${l.year} ${l.branch} Sem-${l.semester} ${l.class_name}${l.start_time ? ` · ${l.start_time}` : ''}`,
        date: l.lecture_date,
      });
    });

    filteredPracticals.slice(0, 4).forEach((p) => {
      items.push({
        id: `prac-${p.id}`,
        kind: 'PRACTICAL',
        title: p.title ? `Practical: ${p.title}` : `${p.subject_name} Practical`,
        meta: `${p.year} ${p.branch} Sem-${p.semester} ${p.class_name}`,
        date: p.practical_date,
      });
    });

    return items.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);
  }, [filteredActivities, filteredLectures, filteredPracticals]);

  const hasTimelineError = Boolean(queryErrors.activities && queryErrors.lectures && queryErrors.practicals);
  const partialFeedErrorCount = Object.keys(queryErrors).length;

  const activeFilterCount = [
    yearFilter,
    semesterFilter,
    branchFilter,
    classFilter,
    startDate,
    endDate,
  ].filter(Boolean).length;

  const activeYearBadge = useMemo(() => {
    if (yearFilter) return yearFilter;
    if (yearOptions.length === 1) return yearOptions[0];
    if (yearOptions.length > 1) return `${yearOptions[0]}–${yearOptions[yearOptions.length - 1]}`;
    return null;
  }, [yearFilter, yearOptions]);

  const activeSemesterBadge = useMemo(() => {
    if (semesterFilter) return formatSemesterLabel(semesterFilter, semesters, 'short');
    if (semesters.length > 0) return `Sems 1–${semesters.length}`;
    return null;
  }, [semesterFilter, semesters]);

  const resetFilters = () => {
    setYearFilter('');
    setSemesterFilter('');
    setBranchFilter('');
    setClassFilter('');
    setStartDate('');
    setEndDate('');
  };

  if (role !== 'HOD') {
    return <p className="alert-error">Access denied. HODs only.</p>;
  }

  return (
    <div className="space-y-6">
      {/* A. Enterprise HOD Welcome Header */}
      <div className="card-fintech !p-5 sm:!p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="badge-amethyst max-w-full">
                <Building2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                <span className="truncate">
                  {hodScope && !hodScope.invalid ? formatHodScopeLabel(hodScope) : 'Department Overview'}
                </span>
              </span>
              {activeYearBadge && (
                <span className="badge-amethyst">{activeYearBadge}</span>
              )}
              {activeSemesterBadge && (
                <span className="badge-amethyst">{activeSemesterBadge}</span>
              )}
              <span className="badge-neutral">
                <Calendar className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#00E5FF]" />
                {todayFormatted}
              </span>
            </div>

            <h1 className="page-title">
              {hodName ? `Welcome, ${hodName}` : 'HOD Dashboard'}
            </h1>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2.5 shrink-0">
            <HodNotificationPopover items={notificationItems} />

            <button
              type="button"
              onClick={() => loadAnalytics(true)}
              disabled={refreshing || loading}
              className="btn-fintech-secondary text-xs sm:text-sm"
              aria-label="Refresh department metrics"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                strokeWidth={2}
              />
              <span>Refresh</span>
            </button>

            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="btn-fintech text-xs sm:text-sm"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
                <span>Reset ({activeFilterCount})</span>
              </button>
            )}
          </div>
        </div>

        {/* Scope Filters Ribbon */}
        <div className="no-print mt-5 border-t border-[#E2E8F0] pt-4 dark:border-[#3B82F6]/20">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label htmlFor="hod-filter-year" className="form-label">Academic Year</label>
              <AcademicYearSelect
                id="hod-filter-year"
                mode="filter"
                value={yearFilter}
                onChange={(nextYear) => {
                  setYearFilter(nextYear);
                  setSemesterFilter((prev) =>
                    resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', hodScope?.academicLevel)
                  );
                }}
                semesters={semesters}
                academicLevel={hodScope?.academicLevel}
                firstYearOnly={Boolean(hodScope?.firstYearOnly)}
                existingValues={yearOptions}
              />
            </div>

            <div>
              <label htmlFor="hod-filter-sem" className="form-label">Semester</label>
              <SemesterSelect
                id="hod-filter-sem"
                mode="filter"
                value={semesterFilter}
                onChange={setSemesterFilter}
                semesters={semesters}
                academicYear={yearFilter}
                academicLevel={hodScope?.academicLevel}
                maxSemester={hodScope?.firstYearOnly ? (hodScope.maxSemester ?? 2) : undefined}
                existingValues={existingSemesterValues}
              />
            </div>

            <div>
              {hodScope ? (
                <LockedHodBranchField
                  id="hod-filter-branch"
                  scope={hodScope}
                  label={hodScope.isGroupHod ? 'Branch Filter (DESH 11)' : 'Branch (Locked)'}
                  selectedBranchId={branchFilter}
                  onBranchChange={
                    hodScope.isGroupHod
                      ? (bid) => {
                          setBranchFilter(bid);
                          setClassFilter('');
                        }
                      : undefined
                  }
                  includeAllOption={Boolean(hodScope.isGroupHod)}
                />
              ) : (
                <>
                  <label htmlFor="hod-filter-branch" className="form-label">Branch</label>
                  <select
                    id="hod-filter-branch"
                    value={branchFilter}
                    onChange={(e) => setBranchFilter(e.target.value)}
                    className="w-full"
                  >
                    <option value="">All Branches</option>
                    {branchOptions.map((b) => (
                      <option key={b} value={b}>{b}</option>
                    ))}
                  </select>
                </>
              )}
            </div>

            <div>
              <label htmlFor="hod-filter-class" className="form-label">Class</label>
              <select
                id="hod-filter-class"
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                className="w-full"
              >
                <option value="">All Classes</option>
                {classOptions.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="hod-filter-start" className="form-label">From Date</label>
              <input
                id="hod-filter-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="hod-filter-end" className="form-label">To Date</label>
              <input
                id="hod-filter-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full"
              />
            </div>
          </div>
        </div>
      </div>

      <SemesterMigrationNotice show={semMigrationPending} />

      {error && (
        <p role="alert" className="alert-error">
          {error}
        </p>
      )}

      {!loading && !error && (!hodScope || hodScope.invalid) && (
        <p role="status" className="alert-warn">
          {hodScope?.error || 'Department assignment was not found on your HOD profile. Contact Admin if counts appear incomplete.'}
        </p>
      )}

      {!loading && !error && partialFeedErrorCount > 0 && (
        <p role="alert" className="alert-warn">
          Some department metrics are temporarily unavailable.
        </p>
      )}

      {/* B. Primary Department KPI Cards Grid (8 Balanced Metric Cards) */}
      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {/* 1. Total Students */}
            <Link to="/hod/students" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#EFF6FF] text-[#2563EB] ring-1 ring-[#93C5FD] transition group-hover:bg-[#2563EB] group-hover:text-white dark:bg-[#111B40] dark:text-[#00E5FF] dark:ring-[#2979FF]/40">
                  <Users className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] transition group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" />
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Total Students</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {queryErrors.students ? '—' : filteredStudents.length}
                  </span>
                  <span
                    className={
                      queryErrors.students || queryErrors.records || defaulterStudents.length > 0
                        ? 'badge-rose'
                        : 'badge-green'
                    }
                  >
                    {queryErrors.students || queryErrors.records
                      ? 'Unavailable'
                      : defaulterStudents.length > 0
                        ? `${defaulterStudents.length} < ${attendanceThreshold}%`
                        : 'All Regular'}
                  </span>
                </div>
              </div>
            </Link>

            {/* 2. Total Faculty */}
            <Link to="/hod/faculty" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#EFF6FF] text-[#1D4ED8] ring-1 ring-[#93C5FD] transition group-hover:bg-[#2563EB] group-hover:text-white dark:bg-[#111B40] dark:text-[#00E5FF] dark:ring-[#2979FF]/40">
                  <GraduationCap className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] transition group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" />
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Total Faculty &amp; Staff</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {queryErrors.faculty ? '—' : filteredFaculty.length}
                  </span>
                  <span className="text-xs font-medium text-[#64748B] dark:text-[#B8C7E8] tabular-nums">
                    {queryErrors.faculty ? 'Data unavailable' : `${allocatedFacultyCount} active in classes`}
                  </span>
                </div>
              </div>
            </Link>

            {/* 3. Today's Lectures */}
            <button
              type="button"
              onClick={() => setOverviewTab('LECTURES')}
              className="print-keep card-fintech-interactive group flex flex-col justify-between text-left"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-50 text-cyan-700 ring-1 ring-cyan-200 transition group-hover:bg-cyan-600 group-hover:text-white dark:bg-[#00E5FF]/10 dark:text-[#00E5FF] dark:ring-[#00E5FF]/35">
                  <CalendarClock className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <span className="text-xs font-semibold text-[#2563EB] dark:text-[#00E5FF]">
                  {todayWeekday}
                </span>
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Today&apos;s Lectures</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {queryErrors.timetables ? '—' : todayScheduledLectures.length}
                  </span>
                  <span className="text-xs font-medium text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                    {queryErrors.lectures ? 'Logs unavailable' : `${todayConductedLectures.length} logged today`}
                  </span>
                </div>
              </div>
            </button>

            {/* 4. Pending Attendance */}
            <a
              href="#hod-pending-actions"
              className="card-fintech-interactive group flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <span
                  className={`flex h-10 w-10 items-center justify-center rounded-xl ring-1 transition ${queryErrors.timetables || queryErrors.lectures
                    ? 'bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-500/30'
                    : pendingTodayLectures.length > 0
                      ? 'bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-500/30'
                      : 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-500/30'
                    }`}
                >
                  <Clock className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] transition group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" />
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Pending Attendance</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {queryErrors.timetables || queryErrors.lectures ? '—' : pendingTodayLectures.length}
                  </span>
                  <span
                    className={
                      queryErrors.timetables || queryErrors.lectures
                        ? 'badge-rose'
                        : pendingTodayLectures.length > 0
                          ? 'badge-amber'
                          : 'badge-green'
                    }
                  >
                    {queryErrors.timetables || queryErrors.lectures
                      ? 'Unavailable'
                      : pendingTodayLectures.length > 0
                        ? 'Due Today'
                        : 'Up to Date'}
                  </span>
                </div>
              </div>
            </a>

            {/* 5. Attendance Percentage */}
            <button
              type="button"
              onClick={() => setOverviewTab('TRENDS')}
              className="print-keep card-fintech-interactive group flex flex-col justify-between text-left"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 transition group-hover:bg-emerald-600 group-hover:text-white dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-500/30">
                  <Percent className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <span className="text-xs font-semibold text-[#2563EB] dark:text-[#00E5FF]">
                  View Trend
                </span>
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Attendance Rate</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {attendanceSummary.pct !== null ? `${attendanceSummary.pct}%` : '—'}
                  </span>
                  <span className="text-xs font-medium text-[#475569] dark:text-[#B8C7E8] truncate">
                    {attendanceSummary.subtitle}
                  </span>
                </div>
              </div>
            </button>

            {/* 6. Pending Approvals */}
            <Link
              to="/hod/attendance-corrections"
              className="card-fintech-interactive group flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <span
                  className={`flex h-10 w-10 items-center justify-center rounded-xl ring-1 transition ${queryErrors.corrections || pendingCorrections.length > 0
                    ? 'bg-pink-50 text-pink-700 ring-pink-200 dark:bg-[#FF2E93]/15 dark:text-[#FF7AC0] dark:ring-[#FF2E93]/40'
                    : 'bg-[#EFF6FF] text-[#2563EB] ring-[#93C5FD] dark:bg-[#111B40] dark:text-[#00E5FF] dark:ring-[#2979FF]/40'
                    }`}
                >
                  <ClipboardCheck className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] transition group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" />
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Pending Approvals</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {queryErrors.corrections ? '—' : pendingCorrections.length}
                  </span>
                  <span
                    className={
                      queryErrors.corrections || pendingCorrections.length > 0
                        ? 'badge-rose'
                        : 'badge-green'
                    }
                  >
                    {queryErrors.corrections
                      ? 'Unavailable'
                      : pendingCorrections.length > 0
                        ? 'Review Needed'
                        : 'Cleared'}
                  </span>
                </div>
              </div>
            </Link>

            {/* 7. Department Notices */}
            <a
              href="#hod-recent-feeds"
              className="card-fintech-interactive group flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-700 ring-1 ring-violet-200 transition group-hover:bg-violet-600 group-hover:text-white dark:bg-[#8B5CF6]/15 dark:text-[#C4B5FD] dark:ring-[#8B5CF6]/40">
                  <Megaphone className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] transition group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" />
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Department Notices</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {queryErrors.announcements ? '—' : filteredAnnouncements.length}
                  </span>
                  <span className="text-xs font-medium text-[#475569] dark:text-[#B8C7E8]">
                    {queryErrors.announcements ? 'Data unavailable' : 'Published notices'}
                  </span>
                </div>
              </div>
            </a>

            {/* 8. Academic Activities */}
            <a
              href="#hod-recent-feeds"
              className="card-fintech-interactive group flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 transition group-hover:bg-emerald-600 group-hover:text-white dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-500/30">
                  <Activity className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] transition group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" />
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Academic Activities</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {queryErrors.activities ? '—' : filteredActivities.length}
                  </span>
                  <span className="text-xs font-medium text-[#475569] dark:text-[#B8C7E8]">
                    {queryErrors.activities ? 'Data unavailable' : 'Events & sessions'}
                  </span>
                </div>
              </div>
            </a>
          </div>

          {/* Infrastructure & Sessions Summary Strip */}
          <div className="card-fintech !py-3 !px-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs font-semibold">
              <Link
                to="/hod/classrooms"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FC] px-3 py-1.5 text-[#1D4ED8] transition hover:border-[#2563EB] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#00E5FF]"
              >
                <Building2 className="h-3.5 w-3.5" />
                <span>Classrooms:</span>
                <span className="font-extrabold tabular-nums">
                  {queryErrors.classrooms ? '—' : filteredClassroomsCount}
                </span>
              </Link>

              <Link
                to="/hod/labs"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FC] px-3 py-1.5 text-[#1D4ED8] transition hover:border-[#2563EB] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#00E5FF]"
              >
                <FlaskConical className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Labs:</span>
                <span className="font-extrabold tabular-nums">
                  {queryErrors.labs ? '—' : filteredLabsCount}
                </span>
                {!queryErrors.labLogs && flaggedLabAlerts.length > 0 && (
                  <span className="ml-1 rounded-md bg-rose-600 px-1.5 py-0.5 text-xs text-white">
                    {flaggedLabAlerts.length} alert
                  </span>
                )}
              </Link>

              <button
                type="button"
                onClick={() => setOverviewTab('LECTURES')}
                className="print-keep inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FC] px-3 py-1.5 text-[#1D4ED8] transition hover:border-[#2563EB] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#00E5FF]"
              >
                <CheckSquare className="h-3.5 w-3.5" />
                <span>Total Lectures:</span>
                <span className="font-extrabold tabular-nums">
                  {queryErrors.lectures ? '—' : filteredLectures.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setOverviewTab('PRACTICALS')}
                className="print-keep inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FC] px-3 py-1.5 text-[#1D4ED8] transition hover:border-[#2563EB] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#00E5FF]"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                <span>Total Practicals:</span>
                <span className="font-extrabold tabular-nums">
                  {queryErrors.practicals ? '—' : filteredPracticals.length}
                </span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowDefaulterModal(true)}
              className={`no-print inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${defaulterStudents.length > 0
                ? 'border border-pink-300 bg-pink-50 text-pink-700 hover:bg-pink-100 dark:border-[#FF2E93]/40 dark:bg-[#FF2E93]/15 dark:text-[#FF7AC0] dark:hover:bg-[#FF2E93]/25'
                : 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/50 dark:text-emerald-300'
                }`}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>
                Defaulter Students (&lt; {attendanceThreshold}%):{' '}
                {queryErrors.students || queryErrors.records ? '—' : defaulterStudents.length}
              </span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Neon Analytics Bento Row: Segmented Attendance Gauge + Standing & Today Execution Donuts */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <div className="min-w-0 card-fintech flex flex-col items-center justify-center">
              <SegmentedNeonRing
                percentage={attendanceSummary.pct}
                label="Department Attendance"
                sublabel={attendanceSummary.subtitle || `Target threshold >= ${attendanceThreshold}%`}
                accent={
                  attendanceSummary.pct !== null && attendanceSummary.pct < attendanceThreshold
                    ? 'magenta'
                    : 'cyan'
                }
              />
            </div>
            <div className="min-w-0">
              <NeonDonutCard
                title="Student Attendance Standing"
                centerValue={queryErrors.students ? '—' : filteredStudents.length}
                centerCaption="Students"
                badgeText={defaulterStudents.length > 0 ? `${defaulterStudents.length} At-Risk` : 'Healthy'}
                badgeAccent={defaulterStudents.length > 0 ? 'magenta' : 'cyan'}
                segments={[
                  { label: `Regular (>= ${attendanceThreshold}%)`, value: regularStudentsCount, accent: 'cyan' },
                  { label: `Defaulters (< ${attendanceThreshold}%)`, value: defaulterStudents.length, accent: 'magenta' },
                ]}
              />
            </div>
            <div className="min-w-0 md:col-span-2 xl:col-span-1">
              <NeonDonutCard
                title="Today's Lecture Execution"
                centerValue={queryErrors.timetables ? '—' : todayScheduledLectures.length}
                centerCaption={todayWeekday}
                badgeText={pendingTodayLectures.length > 0 ? `${pendingTodayLectures.length} Pending` : 'On Time'}
                badgeAccent={pendingTodayLectures.length > 0 ? 'amber' : 'cyan'}
                segments={[
                  { label: 'Logged Today', value: todayConductedLectures.length, accent: 'cyan' },
                  { label: 'Pending Logs', value: pendingTodayLectures.length, accent: 'amber' },
                  { label: 'Correction Queue', value: pendingCorrections.length, accent: 'purple' },
                ]}
              />
            </div>
          </div>
        </div>
      )}

      {/* C & D & F. Main Two-Column ERP Workspace */}
      {!loading && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Left Column (8 cols): Academic Overview */}
          <div className="xl:col-span-8 min-w-0 space-y-6 hod-panel-region">
            <section className="card-fintech space-y-5" aria-label="Academic Overview">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-[#E2E8F0] pb-4 dark:border-[#3B82F6]/20">
                <div>
                  <h2 className="section-title">Academic Overview</h2>
                  <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                    Attendance trends, subject performance, lecture &amp; practical breakdowns, and progress
                  </p>
                </div>

                {/* View Tabs */}
                <div className="no-print flex flex-wrap gap-1.5" role="tablist" aria-label="Academic overview tabs">
                  {(
                    [
                      { id: 'TRENDS', label: 'Trends & Subjects' },
                      { id: 'LECTURES', label: 'Lectures' },
                      { id: 'PRACTICALS', label: 'Practicals' },
                      { id: 'PROGRESS', label: 'Faculty & Progress' },
                    ] as { id: OverviewTab; label: string }[]
                  ).map((t) => {
                    const active = overviewTab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setOverviewTab(t.id)}
                        className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${active
                          ? 'bg-gradient-to-r from-[#2563EB] to-[#2979FF] text-white shadow-glass-sm dark:shadow-[0_0_16px_rgba(41,121,255,0.35)]'
                          : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]'
                          }`}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* TAB 1: Attendance Trends + Subject-wise Statistics */}
              {overviewTab === 'TRENDS' && (
                <div className="space-y-6">
                  <div>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                        Attendance Trend (Recent Lecture Dates)
                      </h3>
                      <Link
                        to="/hod/reports/students"
                        className="no-print btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
                      >
                        Open Student Reports &rarr;
                      </Link>
                    </div>
                    <AttendanceTrendChart points={trendPoints} thresholdPct={attendanceThreshold} />
                  </div>

                  <div className="border-t border-[#E2E8F0] pt-5 dark:border-[#3B82F6]/20">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                        Subject-wise Statistics &amp; Attendance Rate
                      </h3>
                      <Link
                        to="/hod/subjects"
                        className="no-print btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
                      >
                        Manage Subjects &rarr;
                      </Link>
                    </div>
                    <SubjectPerformanceList subjects={subjectMetrics} thresholdPct={attendanceThreshold} />
                  </div>
                </div>
              )}

              {/* TAB 2: Lecture Analytics Breakdown */}
              {overviewTab === 'LECTURES' && (
                <div className="space-y-4">
                  <div className="no-print flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['CLASS', 'DAY', 'WEEK', 'MONTH', 'SEMESTER'] as PeriodTab[]).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setLectureTab(t)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${lectureTab === t
                            ? 'bg-gradient-to-r from-[#2563EB] to-[#2979FF] text-white'
                            : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]'
                            }`}
                        >
                          {t === 'CLASS' ? 'Class-wise' : t === 'DAY' ? 'Day-wise' : t === 'WEEK' ? 'Week-wise' : t === 'MONTH' ? 'Month-wise' : 'Semester-wise'}
                        </button>
                      ))}
                    </div>
                    <Link to="/hod/attendance-corrections" className="btn-inline-action text-xs">
                      Review Lecture Corrections
                    </Link>
                  </div>

                  {queryErrors.lectures ? (
                    <p role="alert" className="alert-error">
                      {queryErrors.lectures}
                    </p>
                  ) : lectureBreakdown.length === 0 ? (
                    <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">
                      No lecture sessions match the selected filters.
                    </p>
                  ) : (
                    <div tabIndex={0} role="region" aria-label="Lecture analytics breakdown" className="table-shell">
                      <table>
                        <caption className="sr-only">Lecture sessions breakdown</caption>
                        <thead>
                          <tr>
                            <th scope="col">Period / Group</th>
                            <th scope="col">Lectures Conducted</th>
                          </tr>
                        </thead>
                        <tbody>
                          {lectureBreakdown.map((b) => (
                            <tr key={b.label}>
                              <td className="font-semibold">{b.label}</td>
                              <td className="tabular-nums font-bold text-[#2563EB] dark:text-[#00E5FF]">{b.count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: Practical Analytics Breakdown */}
              {overviewTab === 'PRACTICALS' && (
                <div className="space-y-4">
                  <div className="no-print flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['CLASS', 'DAY', 'WEEK', 'MONTH', 'SEMESTER'] as PeriodTab[]).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setPracticalTab(t)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${practicalTab === t
                            ? 'bg-gradient-to-r from-[#2563EB] to-[#2979FF] text-white'
                            : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]'
                            }`}
                        >
                          {t === 'CLASS' ? 'Class-wise' : t === 'DAY' ? 'Day-wise' : t === 'WEEK' ? 'Week-wise' : t === 'MONTH' ? 'Month-wise' : 'Semester-wise'}
                        </button>
                      ))}
                    </div>
                    <Link to="/hod/practicals" className="btn-inline-action text-xs">
                      Open Practical Attendance
                    </Link>
                  </div>

                  {queryErrors.practicals ? (
                    <p role="alert" className="alert-error">
                      {queryErrors.practicals}
                    </p>
                  ) : practicalBreakdown.length === 0 ? (
                    <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">
                      No practicals match the selected filters.
                    </p>
                  ) : (
                    <div tabIndex={0} role="region" aria-label="Practical analytics breakdown" className="table-shell">
                      <table>
                        <caption className="sr-only">Practical sessions breakdown</caption>
                        <thead>
                          <tr>
                            <th scope="col">Period / Group</th>
                            <th scope="col">Practicals Count</th>
                          </tr>
                        </thead>
                        <tbody>
                          {practicalBreakdown.map((b) => (
                            <tr key={b.label}>
                              <td className="font-semibold">{b.label}</td>
                              <td className="tabular-nums font-bold text-[#2563EB] dark:text-[#00E5FF]">{b.count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 4: Faculty Academic Activity & Student Progress */}
              {overviewTab === 'PROGRESS' && (
                <div className="space-y-6">
                  {/* Student Academic Standing */}
                  <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-4 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <h3 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                        Student Attendance Standing
                      </h3>
                      <button
                        type="button"
                        onClick={() => setShowDefaulterModal(true)}
                        className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        View Defaulter List &rarr;
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/20 dark:bg-[#0B122C]">
                        <div className="text-xs font-medium text-[#475569] dark:text-[#B8C7E8]">Evaluated Students</div>
                        <div className="mt-1 text-xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                          {queryErrors.students ? '—' : filteredStudents.length}
                        </div>
                      </div>
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-500/30 dark:bg-emerald-950/35">
                        <div className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                          Regular (&ge; {attendanceThreshold}%)
                        </div>
                        <div className="mt-1 text-xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">
                          {queryErrors.students || queryErrors.records ? '—' : regularStudentsCount}
                        </div>
                      </div>
                      <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 dark:border-rose-500/30 dark:bg-rose-950/35">
                        <div className="text-xs font-medium text-rose-700 dark:text-rose-300">
                          At-Risk (&lt; {attendanceThreshold}%)
                        </div>
                        <div className="mt-1 text-xl font-extrabold tabular-nums text-rose-700 dark:text-rose-300">
                          {queryErrors.students || queryErrors.records ? '—' : defaulterStudents.length}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Faculty Academic Activity Table */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                        Faculty Academic Activity
                      </h3>
                      <Link
                        to="/hod/reports/faculty"
                        className="no-print btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
                      >
                        Faculty Reports &rarr;
                      </Link>
                    </div>

                    {queryErrors.faculty ? (
                      <p role="alert" className="alert-error">
                        {queryErrors.faculty}
                      </p>
                    ) : facultyActivityRows.length === 0 ? (
                      <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">
                        No faculty records found in the selected scope.
                      </p>
                    ) : (
                      <div tabIndex={0} role="region" aria-label="Faculty academic activity" className="table-shell">
                        <table className="min-w-[540px]">
                          <caption className="sr-only">Faculty academic activity summary</caption>
                          <thead>
                            <tr>
                              <th scope="col">Faculty Member</th>
                              <th scope="col">Dept</th>
                              <th scope="col">Subjects</th>
                              <th scope="col">Lectures Logged</th>
                              <th scope="col">Standing</th>
                            </tr>
                          </thead>
                          <tbody>
                            {facultyActivityRows.slice(0, 10).map((f) => (
                              <tr key={f.id}>
                                <td className="font-semibold">{f.name}</td>
                                <td className="text-[#475569] dark:text-[#B8C7E8]">{f.department}</td>
                                <td className="tabular-nums">{f.subjectCount}</td>
                                <td className="tabular-nums font-semibold text-[#2563EB] dark:text-[#00E5FF]">
                                  {f.lecturesCount}
                                </td>
                                <td>
                                  {f.defaulterFlags > 0 ? (
                                    <span className="badge-rose">
                                      {f.defaulterFlags} Flagged
                                    </span>
                                  ) : (
                                    <span className="badge-green">Normal</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Right Column (4 cols): Pending Actions & Quick Actions */}
          <div className="xl:col-span-4 min-w-0 space-y-6 hod-panel-region">
            {/* D. Pending Actions */}
            <section id="hod-pending-actions" className="card-fintech space-y-4" aria-label="Pending Actions">
              <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
                <h2 className="section-title">Pending Actions</h2>
                <span className={notificationItems.length > 0 ? 'badge-amber tabular-nums' : 'badge-green tabular-nums'}>
                  {notificationItems.length} queue
                </span>
              </div>

              {queryErrors.corrections || queryErrors.timetables || queryErrors.labLogs ? (
                <div role="alert" className="alert-error text-xs">
                  Unable to load some pending queue items (
                  {[
                    queryErrors.corrections ? 'corrections' : null,
                    queryErrors.timetables ? 'timetable' : null,
                    queryErrors.labLogs ? 'lab logs' : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  ).
                </div>
              ) : null}

              {!queryErrors.corrections &&
                !queryErrors.timetables &&
                !queryErrors.labLogs &&
                pendingCorrections.length === 0 &&
                pendingTodayLectures.length === 0 &&
                flaggedLabAlerts.length === 0 &&
                defaulterStudents.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#93C5FD] bg-[#EFF6FF]/60 py-8 px-4 text-center dark:border-[#3B82F6]/30 dark:bg-[#111B40]">
                  <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400 mb-2" />
                  <p className="text-sm font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                    All pending actions cleared
                  </p>
                  <p className="mt-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                    No unreviewed corrections, unlogged lectures today, or lab faults.
                  </p>
                </div>
              ) : pendingCorrections.length > 0 ||
                pendingTodayLectures.length > 0 ||
                flaggedLabAlerts.length > 0 ||
                (!queryErrors.students && !queryErrors.records && defaulterStudents.length > 0) ? (
                <div className="space-y-3">
                  {/* Pending Correction Requests */}
                  {pendingCorrections.slice(0, 4).map((corr) => {
                    const sess = getRelSingle(corr.session);
                    const stu = getRelSingle(corr.student);
                    const facName = getRelName(corr.faculty);
                    return (
                      <div
                        key={corr.id}
                        className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="badge-rose">Approval</span>
                              <span className="text-xs font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">
                                Roll {stu?.roll_no ?? '-'}
                              </span>
                            </div>
                            <p className="mt-1 text-xs font-medium text-[#475569] dark:text-[#B8C7E8]">
                              {sess?.subject_name ?? 'Theory Session'} · {corr.original_status} &rarr; {corr.requested_status}
                            </p>
                            {facName && (
                              <p className="text-xs text-[#64748B] dark:text-[#8294BC]">
                                Requested by {facName}
                              </p>
                            )}
                          </div>
                          <Link
                            to="/hod/attendance-corrections"
                            className="no-print btn-inline-action shrink-0 rounded-lg bg-[#2563EB] px-3 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
                          >
                            Review
                          </Link>
                        </div>
                      </div>
                    );
                  })}

                  {pendingCorrections.length > 4 && (
                    <Link
                      to="/hod/attendance-corrections"
                      className="no-print btn-inline-action w-full justify-center text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
                    >
                      View all {pendingCorrections.length} correction requests &rarr;
                    </Link>
                  )}

                  {/* Unlogged Lectures Scheduled Today */}
                  {pendingTodayLectures.slice(0, 3).map((lec) => (
                    <div
                      key={lec.id}
                      className="rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-500/30 dark:bg-amber-950/30"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="badge-amber">Unlogged Today</span>
                          <div className="mt-1 text-xs font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">
                            {lec.subject_name}
                          </div>
                          <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                            {lec.branch} {lec.class_name} · {lec.start_time.slice(0, 5)}–{lec.end_time.slice(0, 5)}
                            {getRelName(lec.faculty) ? ` · ${getRelName(lec.faculty)}` : ''}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}

                  {/* Lab Status Alerts */}
                  {flaggedLabAlerts.slice(0, 2).map((lab) => (
                    <div
                      key={lab.id}
                      className="rounded-xl border border-rose-200 bg-rose-50 p-3 dark:border-rose-500/30 dark:bg-rose-950/30"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="badge-rose">{lab.live_status}</span>
                          <div className="mt-1 text-xs font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">
                            {getRelName(lab.lab) ?? 'Laboratory'}
                          </div>
                          <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                            Non-working: {lab.non_working_systems} · Internet: {lab.internet_status}
                          </div>
                        </div>
                        <Link
                          to="/hod/labs"
                          className="no-print btn-inline-action shrink-0 text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
                        >
                          Labs
                        </Link>
                      </div>
                    </div>
                  ))}

                  {/* Defaulters Review Callout */}
                  {!queryErrors.students && !queryErrors.records && defaulterStudents.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowDefaulterModal(true)}
                      className="no-print flex w-full items-center justify-between gap-3 rounded-xl border border-[#93C5FD] bg-[#EFF6FF] p-3 text-left transition hover:bg-[#DBEAFE] dark:border-[#FF2E93]/35 dark:bg-[#FF2E93]/15 dark:hover:bg-[#FF2E93]/25"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[#1D4ED8] dark:text-[#F4F7FF]">
                          {defaulterStudents.length} Students Below {attendanceThreshold}% Attendance
                        </div>
                        <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                          Inspect subject &amp; class-wise breakdown
                        </div>
                      </div>
                      <ArrowRight className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#00E5FF]" />
                    </button>
                  )}
                </div>
              ) : null}
            </section>

            {/* F. Quick Actions */}
            <section className="no-print card-fintech space-y-3" aria-label="Quick Actions">
              <h2 className="section-title">Quick Actions</h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-1">
                {[
                  {
                    label: 'Approve Attendance Corrections',
                    to: '/hod/attendance-corrections',
                    icon: ClipboardCheck,
                  },
                  {
                    label: 'Add Faculty / Lab Assistant',
                    to: '/hod/faculty/create',
                    icon: UserPlus,
                  },
                  {
                    label: 'Subject Management',
                    to: '/hod/subjects',
                    icon: BookOpen,
                  },
                  {
                    label: 'Faculty & Lab Allocations',
                    to: '/hod/allocations',
                    icon: SlidersHorizontal,
                  },
                  {
                    label: 'Class Timetable',
                    to: '/hod/timetable',
                    icon: Calendar,
                  },
                  {
                    label: 'Student & Defaulter Reports',
                    to: '/hod/reports/students',
                    icon: FileSpreadsheet,
                  },
                ].map((qa) => {
                  const Icon = qa.icon;
                  return (
                    <Link
                      key={qa.to}
                      to={qa.to}
                      className="group flex items-center justify-between gap-2 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-[#0B122C] transition hover:border-[#2563EB] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#F4F7FF] dark:hover:border-[#00E5FF]/50 dark:hover:bg-[#172554]"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#00E5FF]" strokeWidth={1.75} />
                        <span className="leading-snug">{qa.label}</span>
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#64748B] transition-transform group-hover:translate-x-0.5 group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" />
                    </Link>
                  );
                })}
              </div>
            </section>

            <MfaEnrollmentPanel />
          </div>
        </div>
      )}

      {/* E. Recent Activities & Department Notices */}
      {!loading && (
        <div id="hod-recent-feeds" className="grid grid-cols-1 gap-6 lg:grid-cols-2 hod-panel-region">
          {/* Recent Activities Timeline */}
          <section className="card-fintech space-y-4" aria-label="Recent Department Activities">
            <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Recent Activities &amp; Sessions</h2>
              <Link
                to="/hod/allocations"
                className="no-print btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
              >
                Manage &rarr;
              </Link>
            </div>

            {hasTimelineError ? (
              <p role="alert" className="alert-error">
                {queryErrors.activities ?? queryErrors.lectures ?? queryErrors.practicals}
              </p>
            ) : recentTimeline.length === 0 ? (
              <p className="py-6 text-center text-sm text-[#475569] dark:text-[#B8C7E8]">
                No recent activities or sessions recorded for the selected filters.
              </p>
            ) : (
              <ul className="space-y-3">
                {recentTimeline.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-3 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={
                            item.kind === 'ACTIVITY'
                              ? 'badge-green'
                              : item.kind === 'PRACTICAL'
                                ? 'badge-amber'
                                : 'badge-amethyst'
                          }
                        >
                          {item.kind === 'ACTIVITY' ? 'Event' : item.kind === 'PRACTICAL' ? 'Practical' : 'Lecture'}
                        </span>
                        <span className="text-xs sm:text-sm font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                          {item.title}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                        {item.meta}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-semibold tabular-nums text-[#64748B] dark:text-[#8294BC]">
                      {item.date}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Department Notices */}
          <section className="card-fintech space-y-4" aria-label="Department Notices">
            <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Department Notices</h2>
              <span className="badge-cyan tabular-nums">
                {queryErrors.announcements ? 'Unavailable' : `${filteredAnnouncements.length} published`}
              </span>
            </div>

            {queryErrors.announcements ? (
              <p role="alert" className="alert-error">
                {queryErrors.announcements}
              </p>
            ) : filteredAnnouncements.length === 0 ? (
              <p className="py-6 text-center text-sm text-[#475569] dark:text-[#B8C7E8]">
                No published notices match the selected filters.
              </p>
            ) : (
              <ul className="space-y-3">
                {filteredAnnouncements.slice(0, 6).map((notice) => (
                  <li
                    key={notice.id}
                    className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="min-w-0 break-words text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                        {notice.title}
                      </h3>
                      <span className="badge-amethyst">
                        {notice.branch
                          ? `${notice.branch}${notice.class_name ? ` · ${notice.class_name}` : ''}`
                          : 'All Classes'}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-[#475569] dark:text-[#B8C7E8] line-clamp-2">
                      {notice.content}
                    </p>
                    <div className="mt-2 text-xs text-[#64748B] dark:text-[#8294BC] tabular-nums">
                      {new Date(notice.created_at).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* Accessible Native Dialog Modal for Defaulter Analytics */}
      <ModalDialog
        open={!loading && showDefaulterModal}
        onClose={() => setShowDefaulterModal(false)}
        title="Defaulter Students & Analytics"
        subtitle={`Students with attendance below ${attendanceThreshold}% across filtered classes and subjects.`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            {(['CLASS', 'SUBJECT', 'WEEK'] as DefaulterTab[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setDefaulterTab(t)}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${defaulterTab === t
                  ? 'bg-gradient-to-r from-[#2563EB] to-[#2979FF] text-white'
                  : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]'
                  }`}
              >
                {t === 'CLASS' ? 'Class-wise' : t === 'SUBJECT' ? 'Subject-wise' : 'Week-wise'}
              </button>
            ))}
          </div>
          <Link to="/hod/reports/students" className="btn-inline-action text-xs">
            Open Student Reports
          </Link>
        </div>

        {queryErrors.students || queryErrors.records ? (
          <p role="alert" className="alert-error">
            {queryErrors.students ?? queryErrors.records}
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {defaulterBreakdown.map((item) => (
                <div key={item.label} className="rounded-xl border border-rose-200 bg-rose-50 p-3 dark:border-rose-500/30 dark:bg-rose-950/35">
                  <div className="truncate text-xs text-[#475569] dark:text-[#B8C7E8]">{item.label}</div>
                  <div className="mt-1 text-lg font-bold tabular-nums text-rose-600 dark:text-rose-400">{item.count}</div>
                </div>
              ))}
            </div>

            {defaulterDetailRows.length === 0 ? (
              <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">No defaulter students found for the selected filters.</p>
            ) : (
              <div tabIndex={0} role="region" aria-label="Defaulter student details" className="table-shell">
                <table className="min-w-[540px]">
                  <caption className="sr-only">Defaulter student details</caption>
                  <thead>
                    <tr>
                      <th scope="col">Student Name</th>
                      <th scope="col">Roll Number</th>
                      <th scope="col">Class</th>
                      <th scope="col">Subject</th>
                      <th scope="col">Attendance %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {defaulterDetailRows.map((r, idx) => (
                      <tr key={`${r.studentId}-${r.subject}-${idx}`}>
                        <td className="font-semibold">{r.name}</td>
                        <td className="tabular-nums">{r.roll_no}</td>
                        <td>{r.classLabel}</td>
                        <td>{r.subject}</td>
                        <td className="font-semibold tabular-nums text-rose-600 dark:text-rose-400">{r.percentage}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </ModalDialog>
    </div>
  );
};

export default HodDashboard;
