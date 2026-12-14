// src/pages/admin/InstituteSessionsPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarClock,
  CheckCircle2,
  Clock,
  FlaskConical,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage } from '../../lib/security';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  normalizeAcademicYear,
  normalizeSemesterValue,
  resolveSemesterAfterCourseChange,
  resolveSemesterAfterYearChange,
  resolveYearAfterCourseChange,
  SemesterRow,
} from '../../lib/semesterHelpers';
import {
  AcademicLevel,
  AdminFacultyRow,
  AdminPracticalAttendanceRow,
  AdminPracticalRow,
  AdminStudentRow,
  AdminTheoryRecordRow,
  AdminTheorySessionRow,
  AdminTimetableRow,
  BranchRow,
  fetchAllPages,
  fetchBranchesSafe,
  fetchByIdsChunked,
  fetchFacultySafe,
  fetchStudentsSafe,
  getCurrentHHMM,
  getLocalTodayIso,
  inferAcademicLevel,
  isSameCourseBranch,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';

type SessionTypeFilter = 'ALL' | 'THEORY' | 'PRACTICAL';
type SessionStatusKey = 'ONGOING' | 'UPCOMING' | 'COMPLETED' | 'UNLOGGED' | 'CANCELLED';
type SortField = 'DATE' | 'BRANCH' | 'SUBJECT' | 'FACULTY' | 'STATUS';

interface UnifiedSessionRow {
  id: string;
  sourceLabel: 'Logged Theory' | 'Logged Practical' | 'Today Schedule';
  academicLevel: AcademicLevel | 'UNASSIGNED';
  branchId: string | null;
  branchName: string;
  classYearLabel: string;
  year: string;
  className: string;
  semester: string;
  subject: string;
  sessionType: 'THEORY' | 'PRACTICAL';
  facultyId: string | null;
  facultyName: string;
  sessionDate: string;
  startTime: string;
  endTime: string;
  enrolledCount: number;
  presentCount: number | null;
  markedTotal: number | null;
  status: SessionStatusKey;
}

const PAGE_SIZE = 25;

const InstituteSessionsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [searchParams] = useSearchParams();

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [students, setStudents] = useState<AdminStudentRow[]>([]);
  const [faculty, setFaculty] = useState<AdminFacultyRow[]>([]);
  const [theorySessions, setTheorySessions] = useState<AdminTheorySessionRow[]>([]);
  const [theoryRecords, setTheoryRecords] = useState<AdminTheoryRecordRow[]>([]);
  const [practicals, setPracticals] = useState<AdminPracticalRow[]>([]);
  const [practicalAttendance, setPracticalAttendance] = useState<AdminPracticalAttendanceRow[]>([]);
  const [timetables, setTimetables] = useState<AdminTimetableRow[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const todayWeekday = useMemo(
    () => new Date().toLocaleDateString('en-US', { weekday: 'long' }),
    []
  );

  // Filters (supports URL drilldown params from AdminDashboard)
  const initialRange = searchParams.get('range');
  const initialType = searchParams.get('type');
  const initialStatus = searchParams.get('status');

  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [branchFilter, setBranchFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [facultyFilter, setFacultyFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<SessionTypeFilter>(
    initialType === 'THEORY' || initialType === 'PRACTICAL' ? initialType : 'ALL'
  );
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'TODAY' | SessionStatusKey>(
    initialRange === 'TODAY'
      ? 'TODAY'
      : initialStatus === 'UPCOMING' || initialStatus === 'ONGOING' || initialStatus === 'COMPLETED'
      ? initialStatus
      : 'ALL'
  );
  const [singleDate, setSingleDate] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearch = useDebouncedValue(searchTerm, 180);

  const [sortField, setSortField] = useState<SortField>('DATE');
  const [sortAsc, setSortAsc] = useState(false);
  const [page, setPage] = useState(1);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const fetchTheoryWithStatus = async () => {
      const fullRes = await fetchAllPages<AdminTheorySessionRow>((from, to) =>
        supabase
          .from('theory_attendance_sessions')
          .select('id,faculty_id,subject_name,year,branch,semester,class_name,lecture_date,start_time,end_time,session_status,academic_level,branch_id')
          .order('lecture_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      );
      if (fullRes.error && (fullRes.error.code === '42703' || (fullRes.error.message ?? '').toLowerCase().includes('session_status'))) {
        return await fetchAllPages<AdminTheorySessionRow>((from, to) =>
          supabase
            .from('theory_attendance_sessions')
            .select('id,faculty_id,subject_name,year,branch,semester,class_name,lecture_date,start_time,end_time,academic_level,branch_id')
            .order('lecture_date', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to)
        );
      }
      return fullRes;
    };

    const fetchPracticalsWithStatus = async () => {
      const fullRes = await fetchAllPages<AdminPracticalRow>((from, to) =>
        supabase
          .from('practicals')
          .select('id,faculty_id,title,subject_name,year,branch,semester,class_name,practical_date,practical_time,max_marks,session_status,academic_level,branch_id')
          .order('practical_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      );
      if (fullRes.error && (fullRes.error.code === '42703' || (fullRes.error.message ?? '').toLowerCase().includes('session_status'))) {
        return await fetchAllPages<AdminPracticalRow>((from, to) =>
          supabase
            .from('practicals')
            .select('id,faculty_id,title,subject_name,year,branch,semester,class_name,practical_date,practical_time,max_marks,academic_level,branch_id')
            .order('practical_date', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to)
        );
      }
      return fullRes;
    };

    const [bRes, sRes, fRes, thRes, prRes, ttRes, semRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchStudentsSafe(),
      fetchFacultySafe(),
      fetchTheoryWithStatus(),
      fetchPracticalsWithStatus(),
      fetchAllPages<AdminTimetableRow>((from, to) =>
        supabase
          .from('timetables')
          .select('id,day_of_week,start_time,end_time,subject_name,faculty_id,classroom_id,year,branch,semester,class_name,academic_level,branch_id')
          .order('start_time')
          .order('id')
          .range(from, to)
      ),
      fetchSemestersSafe(),
    ]);

    const thIds = thRes.error ? [] : thRes.data.map((t) => t.id);
    const prIds = prRes.error ? [] : prRes.data.map((p) => p.id);

    const [trRes, paRes] = await Promise.all([
      fetchByIdsChunked<AdminTheoryRecordRow>(thIds, (chunk, from, to) =>
        supabase
          .from('theory_attendance_records')
          .select('session_id,student_id,status')
          .in('session_id', chunk)
          .order('session_id')
          .order('student_id')
          .range(from, to)
      ),
      fetchByIdsChunked<AdminPracticalAttendanceRow>(prIds, (chunk, from, to) =>
        supabase
          .from('practical_attendance')
          .select('practical_id,student_id,status')
          .in('practical_id', chunk)
          .order('practical_id')
          .order('student_id')
          .range(from, to)
      ),
    ]);

    const firstErr =
      bRes.error ||
      sRes.error ||
      fRes.error ||
      semRes.error ||
      (thRes.error ? sanitizeErrorMessage(thRes.error, 'Unable to load theory sessions.') : null) ||
      (prRes.error ? sanitizeErrorMessage(prRes.error, 'Unable to load practicals.') : null) ||
      (ttRes.error ? sanitizeErrorMessage(ttRes.error, 'Unable to load timetable schedule.') : null) ||
      (trRes.error ? sanitizeErrorMessage(trRes.error, 'Unable to load theory attendance records.') : null) ||
      (paRes.error ? sanitizeErrorMessage(paRes.error, 'Unable to load practical attendance records.') : null);

    if (firstErr) setError(firstErr);

    setBranches(bRes.data);
    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);
    setStudents(sRes.data);
    setFaculty(fRes.data);
    setTheorySessions(thRes.error ? [] : thRes.data);
    setTheoryRecords(trRes.error ? [] : trRes.data);
    setPracticals(prRes.error ? [] : prRes.data);
    setPracticalAttendance(paRes.error ? [] : paRes.data);
    setTimetables(ttRes.error ? [] : ttRes.data);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ADMIN') loadData();
  }, [role, loadData]);

  const effectiveLevel = useMemo<'ALL' | AcademicLevel>(() => {
    if (branchFilter) {
      const matched = branches.find((b) => b.id === branchFilter);
      if (matched) return matched.academic_level;
    }
    return levelFilter;
  }, [branches, branchFilter, levelFilter]);

  // Build deduplicated live + scheduled session rows
  const allSessions = useMemo(() => {
    const facMap = new Map(faculty.map((f) => [f.id, f.name]));
    const nowTime = getCurrentHHMM();

    // Cohort enrolled count lookup: branchKey::year::semester::className
    const cohortCounts = new Map<string, number>();
    students.forEach((s) => {
      if (s.status === 'INACTIVE') return;
      const b = resolveRecordBranch(
        { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
        branches
      );
      const bKey = b ? b.id : normKey(s.branch);
      const yrKey = normalizeAcademicYear(s.year) ?? normKey(s.year);
      const semKey = normalizeSemesterValue(s.semester) ?? normKey(s.semester);
      const k = `${bKey}::${yrKey}::${semKey}::${normKey(s.class_name)}`;
      cohortCounts.set(k, (cohortCounts.get(k) ?? 0) + 1);
    });

    const getEnrolledCount = (branchId: string | null, branchName: string, year: string, semester: string, className: string) => {
      const yrKey = normalizeAcademicYear(year) ?? normKey(year);
      const semKey = normalizeSemesterValue(semester) ?? normKey(semester);
      const k = `${branchId ?? normKey(branchName)}::${yrKey}::${semKey}::${normKey(className)}`;
      const exact = cohortCounts.get(k);
      if (exact !== undefined) return exact;
      // Fallback matching text branch name if student records aren't branch_id linked yet
      const kText = `${normKey(branchName)}::${yrKey}::${semKey}::${normKey(className)}`;
      return cohortCounts.get(kText) ?? 0;
    };

    const theoryStats = new Map<string, { present: number; total: number }>();
    theoryRecords.forEach((r) => {
      const cur = theoryStats.get(r.session_id) ?? { present: 0, total: 0 };
      cur.total += 1;
      if (r.status === 'PRESENT') cur.present += 1;
      theoryStats.set(r.session_id, cur);
    });

    const pracStats = new Map<string, { present: number; total: number }>();
    practicalAttendance.forEach((r) => {
      const cur = pracStats.get(r.practical_id) ?? { present: 0, total: 0 };
      cur.total += 1;
      if (r.status === 'PRESENT') cur.present += 1;
      pracStats.set(r.practical_id, cur);
    });

    const rows: UnifiedSessionRow[] = [];

    // 1. Logged Theory Attendance Sessions
    theorySessions.forEach((s) => {
      const matched = resolveRecordBranch(
        { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
        branches
      );
      const lvl = inferAcademicLevel(
        { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
        branches
      );
      const st = (s.start_time ?? '').slice(0, 5);
      const et = (s.end_time ?? '').slice(0, 5);
      const stats = theoryStats.get(s.id);

      let status: SessionStatusKey = 'COMPLETED';
      if (s.session_status === 'CANCELLED') status = 'CANCELLED';
      else if (s.lecture_date > todayIso) status = 'UPCOMING';
      else if (s.lecture_date === todayIso) {
        if (st && et && nowTime >= st && nowTime <= et) status = 'ONGOING';
        else if (st && nowTime < st) status = 'UPCOMING';
        else status = 'COMPLETED';
      }

      rows.push({
        id: `th-${s.id}`,
        sourceLabel: 'Logged Theory',
        academicLevel: lvl,
        branchId: matched?.id ?? s.branch_id ?? null,
        branchName: matched?.branch_name ?? s.branch,
        classYearLabel: `${s.year} · ${s.class_name}`,
        year: s.year,
        className: s.class_name,
        semester: s.semester,
        subject: s.subject_name,
        sessionType: 'THEORY',
        facultyId: s.faculty_id,
        facultyName: facMap.get(s.faculty_id) ?? 'Unknown Faculty',
        sessionDate: s.lecture_date,
        startTime: st || '—',
        endTime: et || '—',
        enrolledCount: getEnrolledCount(matched?.id ?? null, s.branch, s.year, s.semester, s.class_name),
        presentCount: stats ? stats.present : null,
        markedTotal: stats ? stats.total : null,
        status,
      });
    });

    // 2. Practical Sessions
    practicals.forEach((p) => {
      const matched = resolveRecordBranch(
        { branch_id: p.branch_id, academic_level: p.academic_level, branchName: p.branch },
        branches
      );
      const lvl = inferAcademicLevel(
        { branch_id: p.branch_id, academic_level: p.academic_level, branchName: p.branch },
        branches
      );
      const st = (p.practical_time ?? '').slice(0, 5);
      const stats = pracStats.get(p.id);

      let status: SessionStatusKey = 'COMPLETED';
      if (p.session_status === 'CANCELLED') status = 'CANCELLED';
      else if (p.practical_date > todayIso) status = 'UPCOMING';
      else if (p.practical_date === todayIso) {
        if (st && nowTime < st) status = 'UPCOMING';
        else if (stats && stats.total > 0) status = 'COMPLETED';
        else if (st && nowTime >= st) status = 'ONGOING';
      }

      rows.push({
        id: `pr-${p.id}`,
        sourceLabel: 'Logged Practical',
        academicLevel: lvl,
        branchId: matched?.id ?? p.branch_id ?? null,
        branchName: matched?.branch_name ?? p.branch,
        classYearLabel: `${p.year} · ${p.class_name}`,
        year: p.year,
        className: p.class_name,
        semester: p.semester,
        subject: p.subject_name,
        sessionType: 'PRACTICAL',
        facultyId: p.faculty_id,
        facultyName: facMap.get(p.faculty_id) ?? 'Unknown Faculty',
        sessionDate: p.practical_date,
        startTime: st || '—',
        endTime: '—',
        enrolledCount: getEnrolledCount(matched?.id ?? null, p.branch, p.year, p.semester, p.class_name),
        presentCount: stats ? stats.present : null,
        markedTotal: stats ? stats.total : null,
        status,
      });
    });

    // 3. Today's Timetable Scheduled Slots without a matching logged theory session yet
    const todayLogged = theorySessions.filter((s) => s.lecture_date === todayIso);
    const consumedIds = new Set<string>();
    timetables
      .filter((t) => normKey(t.day_of_week) === normKey(todayWeekday))
      .forEach((slot) => {
        const loggedMatch = todayLogged.find(
          (sess) =>
            !consumedIds.has(sess.id) &&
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
        if (loggedMatch) {
          consumedIds.add(loggedMatch.id);
          return;
        }

        const matched = resolveRecordBranch(
          { branch_id: slot.branch_id, academic_level: slot.academic_level, branchName: slot.branch },
          branches
        );
        const lvl = inferAcademicLevel(
          { branch_id: slot.branch_id, academic_level: slot.academic_level, branchName: slot.branch },
          branches
        );
        const st = (slot.start_time ?? '').slice(0, 5);
        const et = (slot.end_time ?? '').slice(0, 5);
        let status: SessionStatusKey = 'UPCOMING';
        if (st && et && nowTime >= st && nowTime <= et) status = 'ONGOING';
        else if (st && nowTime < st) status = 'UPCOMING';
        else status = 'UNLOGGED';

        rows.push({
          id: `tt-${slot.id}`,
          sourceLabel: 'Today Schedule',
          academicLevel: lvl,
          branchId: matched?.id ?? slot.branch_id ?? null,
          branchName: matched?.branch_name ?? slot.branch,
          classYearLabel: `${slot.year || ''} · ${slot.class_name}`.replace(/^\s*·\s*/, ''),
          year: slot.year || '',
          className: slot.class_name,
          semester: slot.semester,
          subject: slot.subject_name,
          sessionType: 'THEORY',
          facultyId: slot.faculty_id,
          facultyName: slot.faculty_id ? facMap.get(slot.faculty_id) ?? 'Assigned' : 'Unassigned',
          sessionDate: todayIso,
          startTime: st || '—',
          endTime: et || '—',
          enrolledCount: getEnrolledCount(matched?.id ?? null, slot.branch, slot.year, slot.semester, slot.class_name),
          presentCount: null,
          markedTotal: null,
          status,
        });
      });

    return rows;
  }, [branches, students, faculty, theorySessions, theoryRecords, practicals, practicalAttendance, timetables, todayIso, todayWeekday]);

  // Filter options derived from live session rows
  const existingSessionYears = useMemo(() => allSessions.map((r) => r.year), [allSessions]);
  const existingSessionSems = useMemo(
    () => allSessions.filter((r) => matchesYearFilter(r.year, yearFilter)).map((r) => r.semester),
    [allSessions, yearFilter]
  );
  const classOpts = useMemo(
    () =>
      [
        ...new Set(
          allSessions
            .filter(
              (r) =>
                matchesYearFilter(r.year, yearFilter) &&
                matchesSemesterFilter(r.semester, semesterFilter)
            )
            .map((r) => r.className)
            .filter(Boolean)
        ),
      ].sort(),
    [allSessions, yearFilter, semesterFilter]
  );
  const subjectOpts = useMemo(() => [...new Set(allSessions.map((r) => r.subject).filter(Boolean))].sort(), [allSessions]);
  const branchOpts = useMemo(
    () =>
      branches
        .filter((b) => levelFilter === 'ALL' || b.academic_level === levelFilter)
        .map((b) => ({ id: b.id, label: `${b.academic_level} · ${b.branch_name} (${b.branch_code})` })),
    [branches, levelFilter]
  );

  // Filtered + Sorted Sessions
  const filteredSessions = useMemo(() => {
    const filtered = allSessions.filter((r) => {
      if (levelFilter !== 'ALL' && r.academicLevel !== levelFilter) return false;
      if (branchFilter) {
        if (r.branchId !== branchFilter) {
          const targetBranch = branches.find((b) => b.id === branchFilter);
          if (!targetBranch || normKey(r.branchName) !== normKey(targetBranch.branch_name)) return false;
        }
      }
      if (yearFilter && !matchesYearFilter(r.year, yearFilter)) return false;
      if (classFilter && normKey(r.className) !== normKey(classFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(r.semester, semesterFilter)) return false;
      if (subjectFilter && normKey(r.subject) !== normKey(subjectFilter)) return false;
      if (facultyFilter && r.facultyId !== facultyFilter) return false;
      if (typeFilter !== 'ALL' && r.sessionType !== typeFilter) return false;
      if (statusFilter === 'TODAY' && r.sessionDate !== todayIso) return false;
      if (statusFilter !== 'ALL' && statusFilter !== 'TODAY' && r.status !== statusFilter) return false;
      if (singleDate && r.sessionDate !== singleDate) return false;
      if (startDate && r.sessionDate < startDate) return false;
      if (endDate && r.sessionDate > endDate) return false;
      if (debouncedSearch.trim()) {
        const q = debouncedSearch.trim().toLowerCase();
        const hit =
          r.subject.toLowerCase().includes(q) ||
          r.branchName.toLowerCase().includes(q) ||
          r.facultyName.toLowerCase().includes(q) ||
          r.classYearLabel.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    return filtered.sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case 'DATE':
          cmp = `${a.sessionDate} ${a.startTime}`.localeCompare(`${b.sessionDate} ${b.startTime}`);
          break;
        case 'BRANCH':
          cmp = a.branchName.localeCompare(b.branchName);
          break;
        case 'SUBJECT':
          cmp = a.subject.localeCompare(b.subject);
          break;
        case 'FACULTY':
          cmp = a.facultyName.localeCompare(b.facultyName);
          break;
        case 'STATUS':
          cmp = a.status.localeCompare(b.status);
          break;
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [
    allSessions,
    levelFilter,
    branchFilter,
    branches,
    yearFilter,
    classFilter,
    semesterFilter,
    subjectFilter,
    facultyFilter,
    typeFilter,
    statusFilter,
    todayIso,
    singleDate,
    startDate,
    endDate,
    debouncedSearch,
    sortField,
    sortAsc,
  ]);

  const statusCounts = useMemo(() => ({
    today: allSessions.filter((s) => s.sessionDate === todayIso).length,
    ongoing: allSessions.filter((s) => s.status === 'ONGOING').length,
    upcoming: allSessions.filter((s) => s.status === 'UPCOMING').length,
    completed: allSessions.filter((s) => s.status === 'COMPLETED').length,
  }), [allSessions, todayIso]);

  const totalPages = Math.max(1, Math.ceil(filteredSessions.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => filteredSessions.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredSessions, currentPage]
  );

  useEffect(() => {
    setPage(1);
  }, [levelFilter, branchFilter, yearFilter, classFilter, semesterFilter, subjectFilter, facultyFilter, typeFilter, statusFilter, singleDate, startDate, endDate, searchTerm]);

  const clearFilters = () => {
    setLevelFilter('ALL');
    setBranchFilter('');
    setYearFilter('');
    setClassFilter('');
    setSemesterFilter('');
    setSubjectFilter('');
    setFacultyFilter('');
    setTypeFilter('ALL');
    setStatusFilter('ALL');
    setSingleDate('');
    setStartDate('');
    setEndDate('');
    setSearchTerm('');
  };

  const toggleSort = (field: SortField) => {
    if (sortField === field) setSortAsc((p) => !p);
    else {
      setSortField(field);
      setSortAsc(field !== 'DATE');
    }
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden="true" />;
    return sortAsc ? (
      <ArrowUp className="h-3 w-3 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
    ) : (
      <ArrowDown className="h-3 w-3 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
    );
  };

  const getAriaSort = (field: SortField): 'ascending' | 'descending' | 'none' =>
    sortField !== field ? 'none' : sortAsc ? 'ascending' : 'descending';

  const hasDateConflict = Boolean(
    statusFilter === 'TODAY' &&
      ((singleDate && singleDate !== todayIso) ||
        (startDate && startDate > todayIso) ||
        (endDate && endDate < todayIso))
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Institute Academic Sessions"
        subtitle="Unified monitoring of Diploma & Degree theory lectures, practicals, attendance turnout, and today's schedule."
        backTo="/admin"
        actions={
          <>
            <button type="button" onClick={loadData} className="btn-fintech-secondary text-xs sm:text-sm">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button type="button" onClick={clearFilters} className="btn-fintech text-xs sm:text-sm">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear Filters</span>
            </button>
          </>
        }
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <div role="alert" className="alert-error">{error}</div>}
      {hasDateConflict && (
        <div role="status" className="alert-warn text-xs sm:text-sm">
          Active filters combine <strong>Today Only</strong> with a different date range, so no sessions match. Click <strong>Clear Filters</strong> or switch Session Status to <strong>All Statuses</strong>.
        </div>
      )}

      {/* Quick Interactive Status Pills */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          aria-pressed={statusFilter === 'TODAY'}
          onClick={() => setStatusFilter((prev) => (prev === 'TODAY' ? 'ALL' : 'TODAY'))}
          className={`card-fintech-interactive text-left flex items-center justify-between ${statusFilter === 'TODAY' ? 'ring-2 ring-[#2563EB] dark:ring-[#00E5FF]' : ''}`}
        >
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] dark:text-[#B8C7E8]">Today&apos;s Sessions</div>
            <div className="mt-1 text-2xl font-extrabold tabular-nums text-[#2563EB] dark:text-[#00E5FF]">{statusCounts.today}</div>
          </div>
          <CalendarClock className="h-6 w-6 shrink-0 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
        </button>

        <button
          type="button"
          aria-pressed={statusFilter === 'ONGOING'}
          onClick={() => setStatusFilter((prev) => (prev === 'ONGOING' ? 'ALL' : 'ONGOING'))}
          className={`card-fintech-interactive text-left flex items-center justify-between ${statusFilter === 'ONGOING' ? 'ring-2 ring-amber-500' : ''}`}
        >
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] dark:text-[#B8C7E8]">Ongoing Sessions</div>
            <div className="mt-1 text-2xl font-extrabold tabular-nums text-amber-700 dark:text-amber-400">{statusCounts.ongoing}</div>
          </div>
          <Activity className="h-6 w-6 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        </button>

        <button
          type="button"
          aria-pressed={statusFilter === 'UPCOMING'}
          onClick={() => setStatusFilter((prev) => (prev === 'UPCOMING' ? 'ALL' : 'UPCOMING'))}
          className={`card-fintech-interactive text-left flex items-center justify-between ${statusFilter === 'UPCOMING' ? 'ring-2 ring-[#2563EB] dark:ring-[#00E5FF]' : ''}`}
        >
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] dark:text-[#B8C7E8]">Upcoming Sessions</div>
            <div className="mt-1 text-2xl font-extrabold tabular-nums">{statusCounts.upcoming}</div>
          </div>
          <Clock className="h-6 w-6 shrink-0 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
        </button>

        <button
          type="button"
          aria-pressed={statusFilter === 'COMPLETED'}
          onClick={() => setStatusFilter((prev) => (prev === 'COMPLETED' ? 'ALL' : 'COMPLETED'))}
          className={`card-fintech-interactive text-left flex items-center justify-between ${statusFilter === 'COMPLETED' ? 'ring-2 ring-emerald-500' : ''}`}
        >
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] dark:text-[#B8C7E8]">Completed Sessions</div>
            <div className="mt-1 text-2xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">{statusCounts.completed}</div>
          </div>
          <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        </button>
      </div>

      {/* Multi-Criteria Session Filters */}
      <div className="no-print card-fintech !p-4 space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="sess-search" className="form-label">Search</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
              <input
                id="sess-search"
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Subject, faculty, branch..."
                className="w-full !pl-9"
              />
            </div>
          </div>

          <div>
            <label htmlFor="sess-level" className="form-label">Diploma / Degree</label>
            <select
              id="sess-level"
              value={levelFilter}
              onChange={(e) => {
                const nextLevel = e.target.value as 'ALL' | AcademicLevel;
                setLevelFilter(nextLevel);
                setBranchFilter('');
                setYearFilter((prev) => resolveYearAfterCourseChange(prev, nextLevel, 'filter'));
                setSemesterFilter((prev) => resolveSemesterAfterCourseChange(prev, nextLevel, semesters, 'filter'));
                setClassFilter('');
              }}
              className="w-full"
            >
              <option value="ALL">All Levels</option>
              <option value="DIPLOMA">Diploma</option>
              <option value="DEGREE">Degree</option>
            </select>
          </div>

          <div>
            <label htmlFor="sess-branch" className="form-label">Branch</label>
            <select
              id="sess-branch"
              value={branchFilter}
              onChange={(e) => {
                const bId = e.target.value;
                setBranchFilter(bId);
                const nextLvl = branches.find((b) => b.id === bId)?.academic_level ?? levelFilter;
                setYearFilter((prev) => resolveYearAfterCourseChange(prev, nextLvl, 'filter'));
                setSemesterFilter((prev) => resolveSemesterAfterCourseChange(prev, nextLvl, semesters, 'filter'));
                setClassFilter('');
              }}
              className="w-full"
            >
              <option value="">All Branches</option>
              {branchOpts.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select>
          </div>

          <div>
            <label htmlFor="sess-fac" className="form-label">Faculty</label>
            <select id="sess-fac" value={facultyFilter} onChange={(e) => setFacultyFilter(e.target.value)} className="w-full">
              <option value="">All Faculty</option>
              {faculty.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="sess-year" className="form-label">Academic Year</label>
            <AcademicYearSelect
              id="sess-year"
              mode="filter"
              value={yearFilter}
              onChange={(nextYear) => {
                setYearFilter(nextYear);
                setSemesterFilter((prev) =>
                  resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', effectiveLevel)
                );
                setClassFilter('');
              }}
              semesters={semesters}
              academicLevel={effectiveLevel}
              existingValues={existingSessionYears}
            />
          </div>

          <div>
            <label htmlFor="sess-sem" className="form-label">Semester</label>
            <SemesterSelect
              id="sess-sem"
              mode="filter"
              value={semesterFilter}
              onChange={(v) => {
                setSemesterFilter(v);
                setClassFilter('');
              }}
              semesters={semesters}
              academicYear={yearFilter}
              academicLevel={effectiveLevel}
              existingValues={existingSessionSems}
            />
          </div>

          <div>
            <label htmlFor="sess-class" className="form-label">Class</label>
            <select id="sess-class" value={classFilter} onChange={(e) => setClassFilter(e.target.value)} className="w-full">
              <option value="">All Classes</option>
              {classOpts.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          <div>
            <label htmlFor="sess-subj" className="form-label">Subject</label>
            <select id="sess-subj" value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)} className="w-full">
              <option value="">All Subjects</option>
              {subjectOpts.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>

          <div>
            <label htmlFor="sess-type" className="form-label">Theory / Practical</label>
            <select id="sess-type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as SessionTypeFilter)} className="w-full">
              <option value="ALL">Theory &amp; Practical</option>
              <option value="THEORY">Theory Only</option>
              <option value="PRACTICAL">Practical Only</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="sess-status" className="form-label">Session Status</label>
            <select
              id="sess-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'TODAY' | SessionStatusKey)}
              className="w-full"
            >
              <option value="ALL">All Statuses</option>
              <option value="TODAY">Today Only</option>
              <option value="ONGOING">Ongoing</option>
              <option value="UPCOMING">Upcoming</option>
              <option value="COMPLETED">Completed</option>
              <option value="UNLOGGED">Unlogged Today</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          <div>
            <label htmlFor="sess-date" className="form-label">Exact Date</label>
            <input id="sess-date" type="date" value={singleDate} onChange={(e) => setSingleDate(e.target.value)} className="w-full" />
          </div>

          <div>
            <label htmlFor="sess-from" className="form-label">From Date</label>
            <input id="sess-from" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full" />
          </div>

          <div>
            <label htmlFor="sess-to" className="form-label">To Date</label>
            <input id="sess-to" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="w-full" />
          </div>
        </div>
      </div>

      {/* Sessions Data Table */}
      {loading ? (
        <LoadingSkeleton rows={6} />
      ) : filteredSessions.length === 0 ? (
        <EmptyState
          title="No sessions match your filters"
          message="Try clearing date bounds, status filters, or search terms."
          action={
            <button type="button" onClick={clearFilters} className="btn-fintech-secondary text-xs">
              Reset Filters
            </button>
          }
        />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569] dark:text-[#B8C7E8]">
            <span>
              Showing {(currentPage - 1) * PAGE_SIZE + 1}–{Math.min(currentPage * PAGE_SIZE, filteredSessions.length)} of{' '}
              <strong className="tabular-nums">{filteredSessions.length}</strong> sessions
            </span>
            <div className="no-print flex items-center gap-2">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="btn-inline-action px-3 text-xs"
              >
                Prev
              </button>
              <span className="font-semibold tabular-nums">Page {currentPage} / {totalPages}</span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="btn-inline-action px-3 text-xs"
              >
                Next
              </button>
            </div>
          </div>

          <div className="md:hidden space-y-3" aria-label="Institute academic sessions mobile list">
            {pageRows.map((row) => (
              <div key={row.id} className="card-fintech !p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">{row.subject}</div>
                    <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                      {row.academicLevel} · {row.branchName} · {row.classYearLabel}
                    </div>
                  </div>
                  <span className={row.status === 'COMPLETED' ? 'badge-green shrink-0' : row.status === 'ONGOING' ? 'badge-amber shrink-0' : row.status === 'CANCELLED' || row.status === 'UNLOGGED' ? 'badge-rose shrink-0' : 'badge-amethyst shrink-0'}>
                    {row.status}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs text-[#475569] dark:text-[#B8C7E8]">
                  <div><strong>Type:</strong> {row.sessionType}</div>
                  <div><strong>Faculty:</strong> {row.facultyName}</div>
                  <div className="col-span-2 tabular-nums">
                    <strong>Schedule:</strong> {row.sessionDate} ({row.startTime}{row.endTime && row.endTime !== '—' ? ` – ${row.endTime}` : ''})
                  </div>
                  <div className="col-span-2 tabular-nums">
                    <strong>Present:</strong> {row.presentCount !== null ? `${row.presentCount}${row.markedTotal !== null ? `/${row.markedTotal}` : ''}` : 'Not Marked'} (Enrolled {row.enrolledCount})
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div tabIndex={0} role="region" aria-label="Institute academic sessions" className="hidden md:block table-shell">
            <table className="min-w-[920px]">
              <caption className="sr-only">Institute-Wide Theory and Practical Academic Sessions</caption>
              <thead>
                <tr>
                  <th scope="col">Level</th>
                  <th scope="col" aria-sort={getAriaSort('BRANCH')}>
                    <button type="button" onClick={() => toggleSort('BRANCH')} className="inline-flex items-center gap-1 uppercase">
                      <span>Branch</span> {renderSortIcon('BRANCH')}
                    </button>
                  </th>
                  <th scope="col">Class / Year / Sem</th>
                  <th scope="col" aria-sort={getAriaSort('SUBJECT')}>
                    <button type="button" onClick={() => toggleSort('SUBJECT')} className="inline-flex items-center gap-1 uppercase">
                      <span>Subject</span> {renderSortIcon('SUBJECT')}
                    </button>
                  </th>
                  <th scope="col">Type</th>
                  <th scope="col" aria-sort={getAriaSort('FACULTY')}>
                    <button type="button" onClick={() => toggleSort('FACULTY')} className="inline-flex items-center gap-1 uppercase">
                      <span>Faculty</span> {renderSortIcon('FACULTY')}
                    </button>
                  </th>
                  <th scope="col" aria-sort={getAriaSort('DATE')}>
                    <button type="button" onClick={() => toggleSort('DATE')} className="inline-flex items-center gap-1 uppercase">
                      <span>Date &amp; Time</span> {renderSortIcon('DATE')}
                    </button>
                  </th>
                  <th scope="col">Enrolled / Present</th>
                  <th scope="col" aria-sort={getAriaSort('STATUS')}>
                    <button type="button" onClick={() => toggleSort('STATUS')} className="inline-flex items-center gap-1 uppercase">
                      <span>Status</span> {renderSortIcon('STATUS')}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <span
                        className={
                          row.academicLevel === 'DIPLOMA'
                            ? 'badge-amethyst'
                            : row.academicLevel === 'DEGREE'
                            ? 'badge-green'
                            : 'badge-amber'
                        }
                      >
                        {row.academicLevel}
                      </span>
                    </td>
                    <td className="font-semibold">{row.branchName}</td>
                    <td className="text-xs">
                      {row.classYearLabel} · {formatSemesterLabel(row.semester, semesters, 'short')}
                    </td>
                    <td>
                      <div className="font-semibold">{row.subject}</div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">{row.sourceLabel}</div>
                    </td>
                    <td>
                      <span className={row.sessionType === 'PRACTICAL' ? 'badge-green' : 'badge-amethyst'}>
                        {row.sessionType === 'PRACTICAL' ? (
                          <><FlaskConical className="h-3 w-3" aria-hidden="true" /> Practical</>
                        ) : (
                          'Theory'
                        )}
                      </span>
                    </td>
                    <td className="text-xs font-medium">{row.facultyName}</td>
                    <td className="text-xs tabular-nums whitespace-nowrap">
                      <div className="font-semibold">{row.sessionDate}</div>
                      <div className="text-[#64748B] dark:text-[#8294BC]">
                        {row.startTime}{row.endTime && row.endTime !== '—' ? ` – ${row.endTime}` : ''}
                      </div>
                    </td>
                    <td className="text-xs tabular-nums whitespace-nowrap">
                      <div>Enrolled: <strong>{row.enrolledCount}</strong></div>
                      <div className="text-[#475569] dark:text-[#B8C7E8]">
                        Present:{' '}
                        <strong>
                          {row.presentCount !== null ? `${row.presentCount}${row.markedTotal !== null ? `/${row.markedTotal}` : ''}` : 'Not Marked'}
                        </strong>
                      </div>
                    </td>
                    <td>
                      <span
                        className={
                          row.status === 'COMPLETED'
                            ? 'badge-green'
                            : row.status === 'ONGOING'
                            ? 'badge-amber'
                            : row.status === 'CANCELLED' || row.status === 'UNLOGGED'
                            ? 'badge-rose'
                            : 'badge-amethyst'
                        }
                      >
                        {row.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="no-print flex items-center justify-end gap-2 text-xs text-[#475569] dark:text-[#B8C7E8]">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="btn-inline-action px-3 text-xs"
              >
                Prev
              </button>
              <span className="font-semibold tabular-nums">Page {currentPage} / {totalPages}</span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="btn-inline-action px-3 text-xs"
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default InstituteSessionsPage;
