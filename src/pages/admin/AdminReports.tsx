// src/pages/admin/AdminReports.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FileDown,
  FileSpreadsheet,
  FileText,
  Printer,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage } from '../../lib/security';
import type { PdfReportOptions } from '../../lib/reportFormatters';
import PageHeader from '../../components/ui/PageHeader';
import TimetableReportPanel from '../../components/timetable/TimetableReportPanel';
import AdjustmentReportPanel from '../../components/timetable/AdjustmentReportPanel';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  resolveSemesterAfterCourseChange,
  resolveSemesterAfterYearChange,
  resolveYearAfterCourseChange,
  SemesterRow,
} from '../../lib/semesterHelpers';
import {
  AcademicLevel,
  AdminFacultyBranchRow,
  AdminFacultyRow,
  AdminHodAssignmentRow,
  AdminHodRow,
  AdminPracticalRow,
  AdminProfileRow,
  AdminStudentRow,
  AdminSubjectAllocationRow,
  AdminTheoryRecordRow,
  AdminTheorySessionRow,
  BranchRow,
  buildFacultyBranchAssignmentsMap,
  facultyMatchesBranch,
  fetchAllPages,
  fetchBranchesSafe,
  fetchByIdsChunked,
  fetchFacultyBranchesSafe,
  fetchFacultySafe,
  fetchHodsSafe,
  formatBranchLabel,
  fetchInstituteName,
  fetchProfilesSafe,
  fetchStudentsSafe,
  formatDateShort,
  formatDateTimeShort,
  getLocalTodayIso,
  inferAcademicLevel,
  isMissingRelationError,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { fetchActiveSubjectAllocationsSafe } from '../../lib/subjectHelpers';

type ReportKey =
  | 'INSTITUTE_OVERVIEW'
  | 'BRANCH_WISE_STUDENTS'
  | 'DIPLOMA_STUDENTS'
  | 'DEGREE_STUDENTS'
  | 'BRANCH_WISE_FACULTY'
  | 'COMPLETE_FACULTY_LIST'
  | 'HOD_LIST'
  | 'ACTIVE_HODS'
  | 'DISABLED_HODS'
  | 'BRANCH_ASSIGNMENTS'
  | 'ALL_SESSIONS'
  | 'THEORY_SESSIONS'
  | 'PRACTICAL_SESSIONS'
  | 'FACULTY_WISE_SESSIONS'
  | 'DAILY_ACADEMIC'
  | 'DATE_RANGE_ACADEMIC'
  | 'STUDENT_ATTENDANCE';

const REPORT_CATALOG: { key: ReportKey; label: string; group: string }[] = [
  { key: 'INSTITUTE_OVERVIEW', label: '1. Complete Institute Overview', group: 'Institute' },
  { key: 'BRANCH_WISE_STUDENTS', label: '2. Branch-Wise Student Count', group: 'Students' },
  { key: 'DIPLOMA_STUDENTS', label: '3. Diploma Student Report', group: 'Students' },
  { key: 'DEGREE_STUDENTS', label: '4. Degree Student Report', group: 'Students' },
  { key: 'BRANCH_WISE_FACULTY', label: '5. Branch-Wise Faculty Count', group: 'Faculty' },
  { key: 'COMPLETE_FACULTY_LIST', label: '6. Complete Faculty List', group: 'Faculty' },
  { key: 'HOD_LIST', label: '7. Complete HOD List', group: 'HOD' },
  { key: 'ACTIVE_HODS', label: '8. Active HOD Report', group: 'HOD' },
  { key: 'DISABLED_HODS', label: '9. Disabled HOD Report', group: 'HOD' },
  { key: 'BRANCH_ASSIGNMENTS', label: '10. Branch Assignment History Report', group: 'HOD' },
  { key: 'ALL_SESSIONS', label: '11. All Lecture Sessions Report', group: 'Sessions' },
  { key: 'THEORY_SESSIONS', label: '12. Theory Sessions Report', group: 'Sessions' },
  { key: 'PRACTICAL_SESSIONS', label: '13. Practical Sessions Report', group: 'Sessions' },
  { key: 'FACULTY_WISE_SESSIONS', label: '14. Faculty-Wise Session Report', group: 'Sessions' },
  { key: 'DAILY_ACADEMIC', label: '15. Daily Academic Report', group: 'Sessions' },
  { key: 'DATE_RANGE_ACADEMIC', label: '16. Date-Range Academic Report', group: 'Sessions' },
  { key: 'STUDENT_ATTENDANCE', label: '17. Student Attendance Report', group: 'Attendance' },
];

const AdminReports: React.FC = () => {
  const { role } = React.useContext(AuthContext);

  const [instituteName, setInstituteName] = useState('E-Institute');
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [students, setStudents] = useState<AdminStudentRow[]>([]);
  const [faculty, setFaculty] = useState<AdminFacultyRow[]>([]);
  const [facultyBranchRows, setFacultyBranchRows] = useState<AdminFacultyBranchRow[]>([]);
  const [hods, setHods] = useState<AdminHodRow[]>([]);
  const [profiles, setProfiles] = useState<AdminProfileRow[]>([]);
  const [assignments, setAssignments] = useState<AdminHodAssignmentRow[]>([]);
  const [allocations, setAllocations] = useState<AdminSubjectAllocationRow[]>([]);
  const [theorySessions, setTheorySessions] = useState<AdminTheorySessionRow[]>([]);
  const [theoryRecords, setTheoryRecords] = useState<AdminTheoryRecordRow[]>([]);
  const [practicals, setPracticals] = useState<AdminPracticalRow[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [adminReportSection, setAdminReportSection] = useState<'INSTITUTE' | 'TIMETABLE' | 'ADJUSTMENTS'>('INSTITUTE');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastGeneratedAt, setLastGeneratedAt] = useState(() => new Date().toLocaleString());
  const [previewPage, setPreviewPage] = useState(1);

  // Selected Report & Filters
  const [reportKey, setReportKey] = useState<ReportKey>('INSTITUTE_OVERVIEW');
  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [branchFilter, setBranchFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [facultyFilter, setFacultyFilter] = useState('');
  const [hodFilter, setHodFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [dailyDate, setDailyDate] = useState(() => getLocalTodayIso());

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const [instName, bRes, sRes, fRes, fbRes, hRes, pRes, aRes, saRes, thRes, prRes, semRes] = await Promise.all([
      fetchInstituteName(),
      fetchBranchesSafe(),
      fetchStudentsSafe(),
      fetchFacultySafe(),
      fetchFacultyBranchesSafe(),
      fetchHodsSafe(),
      fetchProfilesSafe(),
      fetchAllPages<AdminHodAssignmentRow>((from, to) =>
        supabase
          .from('hod_branch_assignments')
          .select('id,hod_id,branch_id,is_current,assigned_by,assigned_at,unassigned_by,unassigned_at,notes')
          .order('assigned_at', { ascending: false })
          .range(from, to)
      ),
      fetchActiveSubjectAllocationsSafe({ includeFaculty: false }),
      fetchAllPages<AdminTheorySessionRow>((from, to) =>
        supabase
          .from('theory_attendance_sessions')
          .select('id,faculty_id,subject_name,year,branch,semester,class_name,lecture_date,start_time,end_time,academic_level,branch_id')
          .order('lecture_date', { ascending: false })
          .range(from, to)
      ),
      fetchAllPages<AdminPracticalRow>((from, to) =>
        supabase
          .from('practicals')
          .select('id,faculty_id,title,subject_name,year,branch,semester,class_name,practical_date,practical_time,max_marks,academic_level,branch_id')
          .order('practical_date', { ascending: false })
          .range(from, to)
      ),
      fetchSemestersSafe(),
    ]);

    const thIds = thRes.error ? [] : thRes.data.map((t) => t.id);
    const trRes = await fetchByIdsChunked<AdminTheoryRecordRow>(thIds, (chunk, from, to) =>
      supabase
        .from('theory_attendance_records')
        .select('session_id,student_id,status')
        .in('session_id', chunk)
        .range(from, to)
    );

    const firstErr =
      bRes.error ||
      sRes.error ||
      fRes.error ||
      hRes.error ||
      semRes.error ||
      (thRes.error ? sanitizeErrorMessage(thRes.error, 'Unable to load theory sessions.') : null) ||
      (trRes.error ? sanitizeErrorMessage(trRes.error, 'Unable to load theory records.') : null) ||
      (prRes.error ? sanitizeErrorMessage(prRes.error, 'Unable to load practical sessions.') : null);
    if (firstErr) setError(firstErr);

    setInstituteName(instName);
    setBranches(bRes.data);
    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);
    setStudents(sRes.data);
    setFaculty(fRes.data);
    setFacultyBranchRows(fbRes.data);
    setHods(hRes.data);
    setProfiles(pRes.data);
    setAssignments(aRes.error && isMissingRelationError(aRes.error) ? [] : aRes.data);
    setAllocations(saRes.error ? [] : saRes.data);
    setTheorySessions(thRes.error ? [] : thRes.data);
    setTheoryRecords(trRes.error ? [] : trRes.data);
    setPracticals(prRes.error ? [] : prRes.data);
    setLastGeneratedAt(new Date().toLocaleString());
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ADMIN') loadData();
  }, [role, loadData]);

  // Dynamic Filter Options from DB
  const existingYearValues = useMemo(() => students.map((s) => s.year), [students]);
  const existingSemesterValues = useMemo(
    () => students.filter((s) => matchesYearFilter(s.year, yearFilter)).map((s) => s.semester),
    [students, yearFilter]
  );
  const classOpts = useMemo(
    () =>
      [
        ...new Set(
          students
            .filter(
              (s) =>
                matchesYearFilter(s.year, yearFilter) &&
                matchesSemesterFilter(s.semester, semesterFilter)
            )
            .map((s) => s.class_name)
            .filter(Boolean)
        ),
      ].sort(),
    [students, yearFilter, semesterFilter]
  );
  const effectiveLevel = useMemo<'ALL' | AcademicLevel>(() => {
    if (branchFilter) {
      const matched = branches.find((b) => b.id === branchFilter);
      if (matched) return matched.academic_level;
    }
    return levelFilter;
  }, [branches, branchFilter, levelFilter]);

  const branchOpts = useMemo(
    () =>
      branches
        .filter((b) => levelFilter === 'ALL' || b.academic_level === levelFilter)
        .map((b) => ({ id: b.id, label: `${b.academic_level} · ${b.branch_name} (${b.branch_code})`, name: b.branch_name })),
    [branches, levelFilter]
  );

  // Common Filter Predicates
  const matchesBranchScope = useCallback(
    (rec: { branch_id?: string | null; academic_level?: string | null; branchName?: string | null }) => {
      const matched = resolveRecordBranch(rec, branches);
      const lvl = inferAcademicLevel(rec, branches);
      if (levelFilter !== 'ALL' && lvl !== levelFilter) return false;
      if (branchFilter) {
        const tb = branches.find((b) => b.id === branchFilter);
        if (matched) return matched.id === branchFilter;
        if (!tb) return false;
        if (rec.academic_level && rec.academic_level.trim().toUpperCase() !== tb.academic_level) return false;
        const candidates = branches.filter((b) => normKey(b.branch_name) === normKey(tb.branch_name));
        return candidates.length === 1 && normKey(rec.branchName) === normKey(tb.branch_name);
      }
      if (hodFilter) {
        const selectedHod = hods.find((h) => h.id === hodFilter);
        if (selectedHod) {
          if (selectedHod.branch_id && matched) return matched.id === selectedHod.branch_id;
          if (
            selectedHod.academic_level &&
            rec.academic_level &&
            selectedHod.academic_level.trim().toUpperCase() !== rec.academic_level.trim().toUpperCase()
          ) {
            return false;
          }
          return Boolean(selectedHod.department && normKey(rec.branchName) === normKey(selectedHod.department));
        }
      }
      return true;
    },
    [branches, levelFilter, branchFilter, hodFilter, hods]
  );

  const facultyBranchesMap = useMemo(
    () => buildFacultyBranchAssignmentsMap(faculty, facultyBranchRows, branches),
    [faculty, facultyBranchRows, branches]
  );

  // Active Report Dataset Generator (Columns + Live Filtered Database Rows)
  const reportOutput = useMemo(() => {
    const title = REPORT_CATALOG.find((c) => c.key === reportKey)?.label.replace(/^\d+\.\s*/, '') || 'Report';
    const facMap = new Map(faculty.map((f) => [f.id, f.name]));
    const profMap = new Map(profiles.map((p) => [p.id, p]));
    const profByEmail = new Map(profiles.map((p) => [normKey(p.email), p]));
    const branchById = new Map(branches.map((b) => [b.id, b]));

    const scopedBranches = branches.filter(
      (b) => (levelFilter === 'ALL' || b.academic_level === levelFilter) && (!branchFilter || b.id === branchFilter)
    );

    const scopedStudents = students.filter((s) => {
      if (!matchesBranchScope({ branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch })) return false;
      if (yearFilter && !matchesYearFilter(s.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(s.semester, semesterFilter)) return false;
      if (classFilter && normKey(s.class_name) !== normKey(classFilter)) return false;
      return true;
    });

    const scopedFaculty = faculty.filter((f) => {
      if (facultyFilter && f.id !== facultyFilter) return false;
      const assigned = facultyBranchesMap.get(f.id) ?? [];
      if (assigned.length > 0) {
        return assigned.some((b) =>
          matchesBranchScope({ branch_id: b.id, academic_level: b.academic_level, branchName: b.branch_name })
        );
      }
      return matchesBranchScope({ branch_id: f.branch_id, academic_level: f.academic_level, branchName: f.department });
    });

    const scopedHods = hods.filter((h) => {
      if (hodFilter && h.id !== hodFilter) return false;
      return matchesBranchScope({ branch_id: h.branch_id, academic_level: h.academic_level, branchName: h.department });
    });

    const filterSessionCommon = (s: {
      branch_id?: string | null;
      academic_level?: string | null;
      branch: string;
      year: string;
      semester: string;
      class_name: string;
      faculty_id: string;
      date: string;
    }, useDailyDate: boolean) => {
      if (!matchesBranchScope({ branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch })) return false;
      if (yearFilter && !matchesYearFilter(s.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(s.semester, semesterFilter)) return false;
      if (classFilter && normKey(s.class_name) !== normKey(classFilter)) return false;
      if (facultyFilter && s.faculty_id !== facultyFilter) return false;
      if (useDailyDate) return s.date === dailyDate;
      if (startDate && s.date < startDate) return false;
      if (endDate && s.date > endDate) return false;
      return true;
    };

    const scopedTheory = theorySessions.filter((t) =>
      filterSessionCommon(
        { ...t, date: t.lecture_date },
        reportKey === 'DAILY_ACADEMIC'
      )
    );
    const scopedPracticals = practicals.filter((p) =>
      filterSessionCommon(
        { ...p, date: p.practical_date },
        reportKey === 'DAILY_ACADEMIC'
      )
    );

    const subjPerFac = new Map<string, Set<string>>();
    allocations.forEach((sa) => {
      const set = subjPerFac.get(sa.faculty_id) ?? new Set<string>();
      set.add(sa.subject_name);
      subjPerFac.set(sa.faculty_id, set);
    });

    const stuTheoryTotals = new Map<string, { present: number; total: number }>();
    const scopedSessIdsAll = new Set(scopedTheory.map((t) => t.id));
    theoryRecords.forEach((r) => {
      if (!scopedSessIdsAll.has(r.session_id)) return;
      const cur = stuTheoryTotals.get(r.student_id) ?? { present: 0, total: 0 };
      cur.total += 1;
      if (r.status === 'PRESENT') cur.present += 1;
      stuTheoryTotals.set(r.student_id, cur);
    });

    switch (reportKey) {
      case 'INSTITUTE_OVERVIEW': {
        const activeHods = scopedHods.filter((h) => (h.account_status ?? 'ACTIVE') === 'ACTIVE').length;
        const dipStu = scopedStudents.filter((s) => inferAcademicLevel({ branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch }, branches) === 'DIPLOMA').length;
        const degStu = scopedStudents.filter((s) => inferAcademicLevel({ branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch }, branches) === 'DEGREE').length;
        const rows: (string | number)[][] = [
          ['Total Branches in Scope', scopedBranches.length],
          ['Active Branches', scopedBranches.filter((b) => b.status === 'ACTIVE').length],
          ['Diploma Students', dipStu],
          ['Degree Students', degStu],
          ['Total Students', scopedStudents.length],
          ['Unique Faculty Members', scopedFaculty.length],
          ['Total HODs', scopedHods.length],
          ['Active HODs', activeHods],
          ['Disabled HODs', scopedHods.length - activeHods],
          ['Theory Lecture Sessions', scopedTheory.length],
          ['Practical Sessions', scopedPracticals.length],
          ['Total Academic Sessions', scopedTheory.length + scopedPracticals.length],
        ];
        return { title, columns: ['Institute Metric', 'Value'], rows };
      }

      case 'BRANCH_WISE_STUDENTS': {
        const rows = scopedBranches.map((b) => {
          const bStu = scopedStudents.filter(
            (s) =>
              resolveRecordBranch({ branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch }, branches)?.id === b.id
          );
          const active = bStu.filter((s) => (s.status ?? 'ACTIVE') === 'ACTIVE').length;
          const classes = new Set(bStu.map((s) => `${s.year}-${s.class_name}`)).size;
          return [b.academic_level, b.branch_name, b.branch_code, bStu.length, active, bStu.length - active, classes];
        });
        return {
          title,
          columns: ['Academic Level', 'Branch', 'Code', 'Total Students', 'Active', 'Inactive', 'Class Groups'],
          rows,
        };
      }

      case 'DIPLOMA_STUDENTS':
      case 'DEGREE_STUDENTS': {
        const targetLvl: AcademicLevel = reportKey === 'DIPLOMA_STUDENTS' ? 'DIPLOMA' : 'DEGREE';
        const rows = scopedStudents
          .filter(
            (s) =>
              inferAcademicLevel({ branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch }, branches) === targetLvl
          )
          .map((s) => {
            const stat = stuTheoryTotals.get(s.id);
            const attText =
              stat && stat.total > 0
                ? `${((stat.present / stat.total) * 100).toFixed(1)}%`
                : '—';
            return [
              s.roll_no,
              s.name,
              s.branch,
              s.year,
              `Sem ${s.semester}`,
              s.class_name,
              s.status ?? 'ACTIVE',
              attText,
            ];
          });
        return {
          title,
          columns: ['Roll No', 'Student Name', 'Branch', 'Year', 'Semester', 'Class', 'Status', 'Attendance %'],
          rows,
        };
      }

      case 'BRANCH_WISE_FACULTY': {
        const rows = scopedBranches.map((b) => {
          const bFac = scopedFaculty.filter((f) =>
            facultyMatchesBranch(f, b, facultyBranchesMap, branches)
          );
          const active = bFac.filter((f) => (f.account_status ?? 'ACTIVE') === 'ACTIVE').length;
          return [b.academic_level, b.branch_name, b.branch_code, bFac.length, active, bFac.length - active];
        });
        return {
          title,
          columns: ['Academic Level', 'Branch', 'Code', 'Faculty Count', 'Active', 'Inactive'],
          rows,
        };
      }

      case 'COMPLETE_FACULTY_LIST': {
        const rows = scopedFaculty.map((f) => {
          const assigned = facultyBranchesMap.get(f.id) ?? [];
          const levelsLabel =
            assigned.length > 0
              ? Array.from(new Set(assigned.map((b) => b.academic_level))).join(' / ')
              : inferAcademicLevel({ branch_id: f.branch_id, academic_level: f.academic_level, branchName: f.department }, branches);
          const branchesLabel =
            assigned.length > 0
              ? assigned.map((b) => formatBranchLabel(b, true)).join(', ')
              : (f.department || '—');
          return [
            f.employee_id || '—',
            f.name,
            f.email,
            levelsLabel,
            branchesLabel,
            f.designation || 'Faculty',
            f.account_status ?? 'ACTIVE',
            Array.from(subjPerFac.get(f.id) ?? []).join(', ') || 'None',
          ];
        });
        return {
          title,
          columns: ['Employee ID', 'Name', 'Email', 'Academic Level', 'Department(s)', 'Designation', 'Status', 'Assigned Subjects'],
          rows,
        };
      }

      case 'HOD_LIST':
      case 'ACTIVE_HODS':
      case 'DISABLED_HODS': {
        const rows = scopedHods
          .filter((h) => {
            const st = (h.account_status ?? 'ACTIVE') === 'DISABLED' ? 'DISABLED' : 'ACTIVE';
            if (reportKey === 'ACTIVE_HODS') return st === 'ACTIVE';
            if (reportKey === 'DISABLED_HODS') return st === 'DISABLED';
            return true;
          })
          .map((h) => {
            const b = h.branch_id ? branchById.get(h.branch_id) : null;
            const prof = (h.user_id ? profMap.get(h.user_id) : undefined) ?? profByEmail.get(normKey(h.email));
            return [
              h.name,
              h.email,
              h.employee_id || '—',
              b?.academic_level ?? h.academic_level ?? '—',
              b ? `${b.branch_name} (${b.branch_code})` : h.department || 'Unassigned',
              h.account_status ?? 'ACTIVE',
              formatDateShort(h.created_at),
              formatDateTimeShort(prof?.last_login_at),
            ];
          });
        return {
          title,
          columns: ['HOD Name', 'Email', 'Employee ID', 'Academic Level', 'Assigned Branch', 'Status', 'Created Date', 'Last Login'],
          rows,
        };
      }

      case 'BRANCH_ASSIGNMENTS': {
        const hodMap = new Map(hods.map((h) => [h.id, h]));
        const rows = assignments
          .filter((a) => !hodFilter || a.hod_id === hodFilter)
          .filter((a) => !branchFilter || a.branch_id === branchFilter)
          .filter((a) => {
            if (levelFilter === 'ALL') return true;
            return branchById.get(a.branch_id)?.academic_level === levelFilter;
          })
          .map((a) => {
            const h = hodMap.get(a.hod_id);
            const b = branchById.get(a.branch_id);
            return [
              h?.name ?? a.hod_id,
              h?.email ?? '—',
              b ? `${b.academic_level} · ${b.branch_name} (${b.branch_code})` : a.branch_id,
              a.is_current ? 'CURRENT' : 'HISTORICAL',
              formatDateTimeShort(a.assigned_at),
              a.unassigned_at ? formatDateTimeShort(a.unassigned_at) : '—',
              a.notes || '—',
            ];
          });
        return {
          title,
          columns: ['HOD Name', 'Email', 'Branch', 'Assignment State', 'Assigned At', 'Ended At', 'Notes'],
          rows,
        };
      }

      case 'ALL_SESSIONS':
      case 'THEORY_SESSIONS':
      case 'PRACTICAL_SESSIONS':
      case 'DAILY_ACADEMIC':
      case 'DATE_RANGE_ACADEMIC': {
        const recBySess = new Map<string, { present: number; total: number }>();
        theoryRecords.forEach((r) => {
          const cur = recBySess.get(r.session_id) ?? { present: 0, total: 0 };
          cur.total += 1;
          if (r.status === 'PRESENT') cur.present += 1;
          recBySess.set(r.session_id, cur);
        });

        const list: (string | number)[][] = [];
        if (reportKey !== 'PRACTICAL_SESSIONS') {
          scopedTheory.forEach((t) => {
            const stats = recBySess.get(t.id);
            list.push([
              t.lecture_date,
              `${t.start_time.slice(0, 5)}–${t.end_time.slice(0, 5)}`,
              inferAcademicLevel({ branch_id: t.branch_id, academic_level: t.academic_level, branchName: t.branch }, branches),
              t.branch,
              `${t.year} Sem-${t.semester} ${t.class_name}`,
              t.subject_name,
              'THEORY',
              facMap.get(t.faculty_id) ?? 'Unknown',
              stats ? `${stats.present}/${stats.total}` : '—',
            ]);
          });
        }
        if (reportKey !== 'THEORY_SESSIONS') {
          scopedPracticals.forEach((p) => {
            list.push([
              p.practical_date,
              p.practical_time.slice(0, 5),
              inferAcademicLevel({ branch_id: p.branch_id, academic_level: p.academic_level, branchName: p.branch }, branches),
              p.branch,
              `${p.year} Sem-${p.semester} ${p.class_name}`,
              p.subject_name,
              'PRACTICAL',
              facMap.get(p.faculty_id) ?? 'Unknown',
              '—',
            ]);
          });
        }
        list.sort((a, b) => String(b[0]).localeCompare(String(a[0])));
        return {
          title,
          columns: ['Date', 'Time', 'Level', 'Branch', 'Class', 'Subject', 'Type', 'Faculty', 'Present/Marked'],
          rows: list,
        };
      }

      case 'FACULTY_WISE_SESSIONS': {
        const rows = scopedFaculty.map((f) => {
          const thCount = scopedTheory.filter((t) => t.faculty_id === f.id).length;
          const prCount = scopedPracticals.filter((p) => p.faculty_id === f.id).length;
          return [
            f.name,
            f.department || '—',
            inferAcademicLevel({ branch_id: f.branch_id, academic_level: f.academic_level, branchName: f.department }, branches),
            thCount,
            prCount,
            thCount + prCount,
          ];
        });
        return {
          title,
          columns: ['Faculty Name', 'Branch', 'Level', 'Theory Sessions', 'Practicals', 'Total Sessions'],
          rows,
        };
      }

      case 'STUDENT_ATTENDANCE': {
        const rows = scopedStudents.map((s) => {
          const stat = stuTheoryTotals.get(s.id);
          const pct =
            stat && stat.total > 0
              ? `${((stat.present / stat.total) * 100).toFixed(1)}%`
              : '—';
          return [
            s.roll_no,
            s.name,
            inferAcademicLevel({ branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch }, branches),
            s.branch,
            `${formatAcademicYearLabel(s.year, 'short')} ${formatSemesterLabel(s.semester, semesters, 'short')} ${s.class_name}`,
            stat ? stat.present : 0,
            stat ? stat.total : 0,
            pct,
          ];
        });
        return {
          title,
          columns: ['Roll No', 'Student Name', 'Level', 'Branch', 'Class', 'Present Sessions', 'Total Marked', 'Attendance %'],
          rows,
        };
      }
    }
  }, [
    reportKey,
    branches,
    students,
    faculty,
    facultyBranchesMap,
    hods,
    profiles,
    assignments,
    allocations,
    theorySessions,
    theoryRecords,
    practicals,
    levelFilter,
    branchFilter,
    yearFilter,
    semesterFilter,
    semesters,
    classFilter,
    facultyFilter,
    hodFilter,
    startDate,
    endDate,
    dailyDate,
    matchesBranchScope,
  ]);

  const filtersSummary = useMemo(() => {
    const parts: string[] = [];
    if (levelFilter !== 'ALL') parts.push(`Level: ${levelFilter}`);
    if (branchFilter) {
      const b = branches.find((br) => br.id === branchFilter);
      if (b) parts.push(`Branch: ${b.academic_level} ${b.branch_name}`);
    }
    if (yearFilter) parts.push(`Year: ${formatAcademicYearLabel(yearFilter, 'full')}`);
    if (semesterFilter) parts.push(formatSemesterLabel(semesterFilter, semesters));
    if (classFilter) parts.push(`Class: ${classFilter}`);
    if (facultyFilter) {
      const f = faculty.find((fac) => fac.id === facultyFilter);
      if (f) parts.push(`Faculty: ${f.name}`);
    }
    if (hodFilter) {
      const h = hods.find((x) => x.id === hodFilter);
      if (h) parts.push(`HOD: ${h.name}`);
    }
    if (reportKey === 'DAILY_ACADEMIC') parts.push(`Date: ${dailyDate}`);
    else if (startDate || endDate) parts.push(`Range: ${startDate || '...'} to ${endDate || '...'}`);
    return parts.join(' | ') || 'All Institute Records';
  }, [
    levelFilter,
    branchFilter,
    branches,
    yearFilter,
    semesterFilter,
    semesters,
    classFilter,
    facultyFilter,
    faculty,
    hodFilter,
    hods,
    reportKey,
    dailyDate,
    startDate,
    endDate,
  ]);

  const resetFilters = () => {
    setLevelFilter('ALL');
    setBranchFilter('');
    setYearFilter('');
    setSemesterFilter('');
    setClassFilter('');
    setFacultyFilter('');
    setHodFilter('');
    setStartDate('');
    setEndDate('');
    setDailyDate(getLocalTodayIso());
  };

  useEffect(() => {
    setPreviewPage(1);
  }, [reportKey, levelFilter, branchFilter, yearFilter, semesterFilter, classFilter, facultyFilter, hodFilter, startDate, endDate, dailyDate]);

  const reportPdfOptions = useMemo(() => {
    const derivedLevel: AcademicLevel | 'ALL' =
      reportKey === 'DIPLOMA_STUDENTS'
        ? 'DIPLOMA'
        : reportKey === 'DEGREE_STUDENTS'
        ? 'DEGREE'
        : effectiveLevel;
    const selectedBranchObj = branchFilter ? branches.find((b) => b.id === branchFilter) : undefined;
    const selectedHodObj = hodFilter ? hods.find((h) => h.id === hodFilter) : undefined;
    const derivedDepartment =
      selectedBranchObj?.branch_name ??
      selectedHodObj?.department ??
      null;
    const derivedPeriod =
      reportKey === 'DAILY_ACADEMIC'
        ? dailyDate
        : startDate || endDate
        ? `${startDate || '...'} to ${endDate || '...'}`
        : undefined;

    return {
      instituteName,
      title: reportOutput.title,
      subtitle: filtersSummary,
      columns: reportOutput.columns,
      rows: reportOutput.rows,
      filename: `einstitute_${reportKey.toLowerCase()}`,
      academicLevel: derivedLevel,
      department: derivedDepartment,
      branchId: branchFilter || null,
      branches,
      academicYear: yearFilter || null,
      semester: semesterFilter || null,
      className: classFilter || null,
      periodLabel: derivedPeriod,
    };
  }, [
    instituteName,
    reportOutput,
    filtersSummary,
    reportKey,
    effectiveLevel,
    branchFilter,
    branches,
    hodFilter,
    hods,
    yearFilter,
    semesterFilter,
    classFilter,
    dailyDate,
    startDate,
    endDate,
  ]);

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const PREVIEW_PAGE_SIZE = 50;
  const previewTotalPages = Math.max(1, Math.ceil(reportOutput.rows.length / PREVIEW_PAGE_SIZE));
  const safePreviewPage = Math.min(previewPage, previewTotalPages);
  const previewRows = reportOutput.rows.slice(
    (safePreviewPage - 1) * PREVIEW_PAGE_SIZE,
    safePreviewPage * PREVIEW_PAGE_SIZE
  );
  const invalidDateRange = Boolean(startDate && endDate && startDate > endDate);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Institute Reports"
        backTo="/admin"
        actions={
          adminReportSection === 'INSTITUTE' ? (
            <>
              <button type="button" onClick={loadData} className="btn-fintech-secondary text-xs">
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Refresh</span>
              </button>
              <button type="button" onClick={resetFilters} className="btn-fintech-secondary text-xs">
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear Filters</span>
              </button>
            </>
          ) : undefined
        }
      />

      <div role="tablist" aria-label="Admin report sections" className="no-print flex flex-wrap gap-2">
        {(
          [
            ['INSTITUTE', 'Institute Reports'],
            ['TIMETABLE', 'Timetable Reports'],
            ['ADJUSTMENTS', 'Faculty Adjustment Reports'],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={adminReportSection === k}
            onClick={() => setAdminReportSection(k)}
            className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-semibold transition ${
              adminReportSection === k
                ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
                : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] hover:text-[#1D4ED8] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
            }`}
          >
            {lbl}
          </button>
        ))}
      </div>

      {adminReportSection === 'TIMETABLE' ? (
        <TimetableReportPanel mode="ADMIN" embedded />
      ) : adminReportSection === 'ADJUSTMENTS' ? (
        <AdjustmentReportPanel mode="ADMIN" embedded />
      ) : (
        <>

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <div role="alert" className="alert-error no-print">{error}</div>}
      {invalidDateRange && (
        <div role="alert" className="alert-warn no-print text-xs sm:text-sm">
          &ldquo;From Date&rdquo; is later than &ldquo;To Date&rdquo;. Adjust the date range to see matching sessions.
        </div>
      )}

      {/* Report Selector + Exports Toolbar */}
      <div className="no-print card-fintech !p-5 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex-1 max-w-xl">
            <label htmlFor="report-select" className="form-label">Select Report</label>
            <select
              id="report-select"
              value={reportKey}
              onChange={(e) => setReportKey(e.target.value as ReportKey)}
              className="w-full font-semibold"
            >
              {REPORT_CATALOG.map((r) => (
                <option key={r.key} value={r.key}>{r.label}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={reportOutput.rows.length === 0}
              onClick={() => {
                setError(null);
                void import('../../lib/docPrintExport')
                  .then(({ printReport }) => printReport(reportPdfOptions as PdfReportOptions))
                  .catch((err) => setError(sanitizeErrorMessage(err, 'Failed to open print preview.')));
              }}
              className="btn-fintech-secondary text-xs"
            >
              <Printer className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
              <span>Print</span>
            </button>

            <button
              type="button"
              disabled={reportOutput.rows.length === 0}
              onClick={() => {
                setError(null);
                void import('../../lib/pdfExport')
                  .then(({ downloadTablePdf }) => downloadTablePdf(reportPdfOptions as PdfReportOptions))
                  .catch((err) => setError(sanitizeErrorMessage(err, 'Failed to generate PDF report.')));
              }}
              className="btn-fintech text-xs"
            >
              <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save as PDF</span>
            </button>

            <button
              type="button"
              disabled={reportOutput.rows.length === 0}
              onClick={() => {
                setError(null);
                void import('../../lib/docPrintExport')
                  .then(({ downloadTableDoc }) => downloadTableDoc(reportPdfOptions as PdfReportOptions))
                  .catch((err) => setError(sanitizeErrorMessage(err, 'Failed to generate DOC report.')));
              }}
              className="btn-fintech-secondary text-xs"
            >
              <FileText className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>Export DOC</span>
            </button>

            <button
              type="button"
              disabled={reportOutput.rows.length === 0}
              onClick={() => {
                setError(null);
                void import('../../lib/exportUtils')
                  .then(({ downloadTableExcel }) =>
                    downloadTableExcel({
                      instituteName,
                      title: reportOutput.title,
                      filtersSummary,
                      columns: reportOutput.columns,
                      rows: reportOutput.rows,
                      filename: `einstitute_${reportKey.toLowerCase()}`,
                    })
                  )
                  .catch((err) => setError(sanitizeErrorMessage(err, 'Failed to export Excel report.')));
              }}
              className="btn-fintech-secondary text-xs"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span>Export Excel</span>
            </button>

            <button
              type="button"
              disabled={reportOutput.rows.length === 0}
              onClick={() => {
                setError(null);
                void import('../../lib/exportUtils')
                  .then(({ downloadTableCsv }) =>
                    downloadTableCsv({
                      instituteName,
                      title: reportOutput.title,
                      filtersSummary,
                      columns: reportOutput.columns,
                      rows: reportOutput.rows,
                      filename: `einstitute_${reportKey.toLowerCase()}`,
                    })
                  )
                  .catch((err) => setError(sanitizeErrorMessage(err, 'Failed to export CSV report.')));
              }}
              className="btn-fintech-secondary text-xs"
            >
              <FileText className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {/* Report Scope Filters */}
        <div className="grid grid-cols-1 gap-3 border-t border-[#E2E8F0] pt-4 dark:border-[#3B82F6]/20 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="rep-level" className="form-label">Academic Level</label>
            <select
              id="rep-level"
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
            <label htmlFor="rep-branch" className="form-label">Branch</label>
            <select
              id="rep-branch"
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
            <label htmlFor="rep-year" className="form-label">Academic Year</label>
            <AcademicYearSelect
              id="rep-year"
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
              existingValues={existingYearValues}
            />
          </div>

          <div>
            <label htmlFor="rep-sem" className="form-label">Semester</label>
            <SemesterSelect
              id="rep-sem"
              mode="filter"
              value={semesterFilter}
              onChange={(v) => {
                setSemesterFilter(v);
                setClassFilter('');
              }}
              semesters={semesters}
              academicYear={yearFilter}
              academicLevel={effectiveLevel}
              existingValues={existingSemesterValues}
            />
          </div>

          <div>
            <label htmlFor="rep-class" className="form-label">Class</label>
            <select id="rep-class" value={classFilter} onChange={(e) => setClassFilter(e.target.value)} className="w-full">
              <option value="">All Classes</option>
              {classOpts.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          <div>
            <label htmlFor="rep-fac" className="form-label">Faculty</label>
            <select id="rep-fac" value={facultyFilter} onChange={(e) => setFacultyFilter(e.target.value)} className="w-full">
              <option value="">All Faculty</option>
              {faculty.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>

          <div>
            <label htmlFor="rep-hod" className="form-label">HOD</label>
            <select id="rep-hod" value={hodFilter} onChange={(e) => setHodFilter(e.target.value)} className="w-full">
              <option value="">All HODs</option>
              {hods.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </select>
          </div>

          {reportKey === 'DAILY_ACADEMIC' ? (
            <div>
              <label htmlFor="rep-daily" className="form-label">Daily Date</label>
              <input id="rep-daily" type="date" value={dailyDate} onChange={(e) => setDailyDate(e.target.value)} className="w-full" />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label htmlFor="rep-from" className="form-label">From Date</label>
                <input id="rep-from" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full" />
              </div>
              <div>
                <label htmlFor="rep-to" className="form-label">To Date</label>
                <input id="rep-to" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="w-full" />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Printable & Preview Report Container */}
      <section className="card-fintech space-y-4">
        <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-[#2563EB] dark:text-[#00E5FF]">
                {instituteName}
              </div>
              <h2 className="text-lg font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                {reportOutput.title}
              </h2>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                Filters: {filtersSummary} · Refreshed: {lastGeneratedAt}
              </p>
            </div>
            <span className="no-print badge-amethyst tabular-nums">
              {reportOutput.rows.length} rows
            </span>
          </div>
        </div>

        {loading ? (
          <LoadingSkeleton rows={6} />
        ) : reportOutput.rows.length === 0 ? (
          <EmptyState
            compact
            title="No records matched"
            message="Adjust the report selection or scope filters to populate rows."
          />
        ) : (
          <div className="space-y-3">
            {previewTotalPages > 1 && (
              <div className="no-print flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569] dark:text-[#B8C7E8]">
                <span>
                  Previewing {(safePreviewPage - 1) * PREVIEW_PAGE_SIZE + 1}–{Math.min(safePreviewPage * PREVIEW_PAGE_SIZE, reportOutput.rows.length)} of{' '}
                  <strong className="tabular-nums">{reportOutput.rows.length}</strong> rows (exports include all rows)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePreviewPage <= 1}
                    onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                    className="btn-inline-action px-3 text-xs"
                  >
                    Prev
                  </button>
                  <span className="font-semibold tabular-nums">Page {safePreviewPage} / {previewTotalPages}</span>
                  <button
                    type="button"
                    disabled={safePreviewPage >= previewTotalPages}
                    onClick={() => setPreviewPage((p) => Math.min(previewTotalPages, p + 1))}
                    className="btn-inline-action px-3 text-xs"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}

            <div tabIndex={0} role="region" aria-label={reportOutput.title} className="table-shell">
              <table className="min-w-[680px]">
                <caption className="sr-only">{reportOutput.title}</caption>
                <thead>
                  <tr>
                    {reportOutput.columns.map((col) => (
                      <th key={col} scope="col">{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((r, rIdx) => (
                    <tr key={rIdx}>
                      {r.map((cell, cIdx) => (
                        <td key={cIdx} className={cIdx === 0 ? 'font-semibold' : ''}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
};

export default AdminReports;
