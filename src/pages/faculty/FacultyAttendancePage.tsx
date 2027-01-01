// src/pages/faculty/FacultyAttendancePage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckSquare, ClipboardCheck } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { FacultyAllocation, getCurrentFacultyContext } from '../../lib/facultyHelpers';
import { GeofenceResult, verifyCampusLocation } from '../../lib/geofence';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { downloadTableExcel } from '../../lib/exportUtils';
import { AcademicLevel, fetchAllPages, fetchByIdsChunked, isRpcMissingError } from '../../lib/adminHelpers';
import { mutateWithOptionalScope } from '../../lib/hodHelpers';
import {
  filterAllocationsBySection,
  formatSubjectOptionLabel,
  isSubjectAllowedInSection,
  mutateWithOptionalFields,
} from '../../lib/subjectHelpers';
import {
  FacultyAdjustmentRow,
  fetchFacultyAdjustmentsSafe,
  getSingleRel,
} from '../../lib/adjustmentHelpers';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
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
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';

type ReportType = 'LECTURE' | 'DAY' | 'WEEK';

const pad2 = (n: number) => String(n).padStart(2, '0');
const toLocalIsoDate = (d: Date = new Date()) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

const currentLocalTime = () => {
  const now = new Date();
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
};

const getWeekBounds = (dateStr: string) => {
  const safe = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : toLocalIsoDate();
  const d = new Date(`${safe}T00:00:00`);
  if (Number.isNaN(d.getTime())) {
    const today = toLocalIsoDate();
    return { start: today, end: today };
  }
  const day = d.getDay(); // 0 = Sun, 1 = Mon...
  const diffToMon = day === 0 ? -6 : 1 - day;
  const start = new Date(d);
  start.setDate(d.getDate() + diffToMon);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return {
    start: toLocalIsoDate(start),
    end: toLocalIsoDate(end),
  };
};

interface RollGridButtonProps {
  studentId: string;
  rollNo: string;
  name: string;
  isPresent: boolean;
  showName: boolean;
  onToggle: (id: string) => void;
  onFocusStudent: (id: string) => void;
}

const RollGridButton = React.memo<RollGridButtonProps>(
  ({ studentId, rollNo, name, isPresent, showName, onToggle, onFocusStudent }) => (
    <button
      type="button"
      onClick={() => onToggle(studentId)}
      onFocus={() => onFocusStudent(studentId)}
      title={`Roll ${rollNo} — ${name} (${isPresent ? 'Present' : 'Absent'})`}
      aria-label={`Roll ${rollNo}, ${name}, ${isPresent ? 'Present' : 'Absent'}`}
      aria-pressed={isPresent}
      className={`min-h-[54px] flex flex-col items-center justify-center rounded-lg border px-2 py-2 text-center transition ${isPresent
        ? 'border-[#2563EB] bg-[#2563EB] text-white shadow-sm ring-2 ring-[#3B82F6]/30 dark:border-[#00E5FF] dark:bg-[#1D4ED8]'
        : 'border-[#CBD5E1] dark:border-[#1E3A8A] bg-white dark:bg-[#111B40] text-[#0B122C] dark:text-[#EFF6FF] hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:border-[#00E5FF] dark:hover:text-[#00E5FF]'
        }`}
    >
      <div className="flex flex-wrap items-center justify-center gap-1">
        <span className="text-sm font-bold tabular-nums">{rollNo}</span>
        <span
          className={`rounded px-1.5 py-0.5 text-[11px] font-bold leading-none ${isPresent
            ? 'bg-white/20 text-white dark:bg-[#00E5FF]/20 dark:text-[#A5F3FC]'
            : 'bg-[#F1F5F9] text-[#64748B] dark:bg-[#1E293B] dark:text-[#94A3B8]'
            }`}
        >
          {isPresent ? 'P' : 'A'}
        </span>
      </div>
      {showName && (
        <span
          className={`mt-1 w-full truncate text-[11px] font-medium leading-tight ${isPresent ? 'text-white/90' : 'text-[#64748B] dark:text-[#93C5FD]'
            }`}
        >
          {name}
        </span>
      )}
    </button>
  )
);

const getAllocBranchKey = (
  a: Pick<FacultyAllocation, 'branch_id' | 'academic_level' | 'branch'>
): string => a.branch_id || `${a.academic_level ?? ''}::${a.branch}`;

const formatAllocBranchLabel = (
  a: Pick<FacultyAllocation, 'academic_level' | 'branch'>
): string => (a.academic_level ? `${a.academic_level === 'DIPLOMA' ? 'Diploma' : 'Degree'} · ${a.branch}` : a.branch);

const FacultyAttendancePage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [searchParams] = useSearchParams();
  const adjustmentIdParam = searchParams.get('adjustmentId')?.trim() || '';
  const [substituteAdj, setSubstituteAdj] = useState<FacultyAdjustmentRow | null>(null);
  const [substituteError, setSubstituteError] = useState<string | null>(null);
  const [facultyId, setFacultyId] = useState<string | null>(null);
  const [facultyLevel, setFacultyLevel] = useState<AcademicLevel | null>(null);
  const [facultyDepartment, setFacultyDepartment] = useState<string | null>(null);
  const [allocations, setAllocations] = useState<FacultyAllocation[]>([]);

  // 1. Branch -> 2. Class -> 3. Year & Semester -> 4. Subject
  const [selectedBranch, setSelectedBranch] = useState('');
  const [selectedClass, setSelectedClass] = useState('');
  const [selectedYearSemKey, setSelectedYearSemKey] = useState('');
  const [selectedAllocId, setSelectedAllocId] = useState('');

  const [students, setStudents] = useState<{ id: string; roll_no: string; name: string }[]>([]);
  const [presentIds, setPresentIds] = useState<Set<string>>(new Set());
  const [activeStudentId, setActiveStudentId] = useState<string | null>(null);
  const [showNamesInGrid, setShowNamesInGrid] = useState(false);

  const [lectureDate, setLectureDate] = useState(() => toLocalIsoDate());
  const [startTime, setStartTime] = useState(() => currentLocalTime());
  const [endTime, setEndTime] = useState('');

  const [geoStatus, setGeoStatus] = useState<GeofenceResult | null>(null);
  const [checkingGeo, setCheckingGeo] = useState(false);

  // Saved sessions & records for reports
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [sessions, setSessions] = useState<any[]>([]);
  const [records, setRecords] = useState<any[]>([]);
  const [reportType, setReportType] = useState<ReportType>('LECTURE');
  const [reportYear, setReportYear] = useState('');
  const [reportSemester, setReportSemester] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [reportDate, setReportDate] = useState(() => toLocalIsoDate());
  const [reportWeekDate, setReportWeekDate] = useState(() => toLocalIsoDate());
  const initializedRef = useRef(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const saveLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Correction Request state
  const [correctionRequests, setCorrectionRequests] = useState<any[]>([]);
  const [corrSessionId, setCorrSessionId] = useState('');
  const [corrRecordId, setCorrRecordId] = useState('');
  const [corrRequestedStatus, setCorrRequestedStatus] = useState<'PRESENT' | 'ABSENT'>('PRESENT');
  const [corrReason, setCorrReason] = useState('');
  const [corrFilter, setCorrFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'>('ALL');
  const [submittingCorr, setSubmittingCorr] = useState(false);
  const corrLockRef = useRef(false);

  const loadFacultyAndReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    const ctx = await getCurrentFacultyContext(user?.email);
    if (ctx.error || !ctx.facultyId) {
      setError(sanitizeErrorMessage(ctx.error, 'Faculty profile not found.'));
      setLoading(false);
      return;
    }

    const theoryAllocations = filterAllocationsBySection(ctx.allocations, 'THEORY');
    setFacultyId(ctx.facultyId);
    setFacultyLevel(ctx.academicLevel);
    setFacultyDepartment(ctx.department);
    setAllocations(theoryAllocations);
    if (theoryAllocations.length > 0 && !initializedRef.current) {
      initializedRef.current = true;
      const firstAlloc = theoryAllocations[0];
      setSelectedBranch(getAllocBranchKey(firstAlloc));
      setSelectedClass(firstAlloc.class_name);
      setSelectedYearSemKey(`${firstAlloc.year}::${firstAlloc.semester}`);
      setSelectedAllocId(firstAlloc.id);
    } else if (theoryAllocations.length === 0) {
      initializedRef.current = false;
      setSelectedBranch('');
      setSelectedClass('');
      setSelectedYearSemKey('');
      setSelectedAllocId('');
    }

    const [sessRes, corrRes, semRes] = await Promise.all([
      fetchAllPages<any>((from, to) =>
        supabase
          .from('theory_attendance_sessions')
          .select('id,subject_name,year,branch,branch_id,academic_level,semester,class_name,lecture_date,start_time,end_time')
          .eq('faculty_id', ctx.facultyId!)
          .order('lecture_date', { ascending: false })
          .order('start_time', { ascending: false })
          .order('id')
          .range(from, to)
      ),
      fetchAllPages<any>((from, to) =>
        supabase
          .from('attendance_correction_requests')
          .select('id,session_id,record_id,original_status,requested_status,reason,status,rejection_remarks,reviewed_at,created_at,session:session_id(branch,class_name,subject_name,lecture_date,start_time,end_time),student:student_id(roll_no,name)')
          .eq('faculty_id', ctx.facultyId!)
          .order('created_at', { ascending: false })
          .order('id')
          .range(from, to)
      ),
      fetchSemestersSafe(),
    ]);

    const sessIds = (sessRes.data ?? []).map((s: any) => s.id).filter(Boolean);
    const recRes = await fetchByIdsChunked<any>(sessIds, (chunk, from, to) =>
      supabase
        .from('theory_attendance_records')
        .select('id,session_id,student_id,status,student:student_id(roll_no,name)')
        .in('session_id', chunk)
        .order('id')
        .range(from, to)
    );

    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);

    if (sessRes.error || recRes.error || corrRes.error || semRes.error) {
      setError(semRes.error || sanitizeErrorMessage(sessRes.error || recRes.error || corrRes.error, 'Failed to load attendance history.'));
    } else {
      const sessList = sessRes.data ?? [];
      setSessions(sessList);
      setRecords(recRes.data ?? []);
      setCorrectionRequests(corrRes.data ?? []);
      if (sessList.length > 0) {
        setSelectedSessionId((prev) => prev || sessList[0].id);
        setCorrSessionId((prev) => prev || sessList[0].id);
      }
    }
    setLoading(false);
  }, [user?.email]);

  useEffect(() => {
    if (role === 'FACULTY') loadFacultyAndReports();
  }, [role, loadFacultyAndReports]);

  const branchOptions = useMemo(() => {
    const map = new Map<string, string>();
    allocations.forEach((a) => {
      const key = getAllocBranchKey(a);
      if (!map.has(key)) {
        map.set(key, formatAllocBranchLabel(a));
      }
    });
    return Array.from(map.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allocations]);

  const classOptions = useMemo(
    () =>
      [...new Set(allocations.filter((a) => getAllocBranchKey(a) === selectedBranch).map((a) => a.class_name))].sort(
        (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
      ),
    [allocations, selectedBranch]
  );

  const yearSemOptions = useMemo(() => {
    const map = new Map<string, { key: string; year: string; semester: string; label: string }>();
    allocations
      .filter((a) => getAllocBranchKey(a) === selectedBranch && a.class_name === selectedClass)
      .forEach((a) => {
        const key = `${a.year}::${a.semester}`;
        if (!map.has(key)) {
          map.set(key, {
            key,
            year: a.year,
            semester: a.semester,
            label: `${formatAcademicYearLabel(a.year, 'short')} · ${formatSemesterLabel(a.semester, semesters, 'full')}`,
          });
        }
      });
    return Array.from(map.values()).sort((a, b) => a.semester.localeCompare(b.semester, undefined, { numeric: true }));
  }, [allocations, selectedBranch, selectedClass, semesters]);

  const subjectOptions = useMemo(
    () =>
      allocations.filter(
        (a) =>
          getAllocBranchKey(a) === selectedBranch &&
          a.class_name === selectedClass &&
          (!selectedYearSemKey || `${a.year}::${a.semester}` === selectedYearSemKey)
      ),
    [allocations, selectedBranch, selectedClass, selectedYearSemKey]
  );

  const selectedAlloc = useMemo(
    () => subjectOptions.find((a) => a.id === selectedAllocId) ?? null,
    [subjectOptions, selectedAllocId]
  );

  const handleBranchChange = (branchKey: string) => {
    setSelectedBranch(branchKey);
    const matchingClasses = [
      ...new Set(allocations.filter((a) => getAllocBranchKey(a) === branchKey).map((a) => a.class_name)),
    ];
    const nextClass = matchingClasses[0] ?? '';
    setSelectedClass(nextClass);
    const nextAlloc = allocations.find((a) => getAllocBranchKey(a) === branchKey && a.class_name === nextClass);
    setSelectedYearSemKey(nextAlloc ? `${nextAlloc.year}::${nextAlloc.semester}` : '');
    setSelectedAllocId(nextAlloc?.id ?? '');
  };

  const handleClassChange = (cls: string) => {
    setSelectedClass(cls);
    const nextAlloc = allocations.find((a) => getAllocBranchKey(a) === selectedBranch && a.class_name === cls);
    setSelectedYearSemKey(nextAlloc ? `${nextAlloc.year}::${nextAlloc.semester}` : '');
    setSelectedAllocId(nextAlloc?.id ?? '');
  };

  const handleYearSemChange = (ysKey: string) => {
    setSelectedYearSemKey(ysKey);
    const nextAlloc = allocations.find(
      (a) =>
        getAllocBranchKey(a) === selectedBranch &&
        a.class_name === selectedClass &&
        (!ysKey || `${a.year}::${a.semester}` === ysKey)
    );
    setSelectedAllocId(nextAlloc?.id ?? '');
  };

  // Load substitute adjustment lecture + server-validated students when ?adjustmentId= is active
  useEffect(() => {
    if (!adjustmentIdParam || !facultyId || role !== 'FACULTY') {
      setSubstituteAdj(null);
      setSubstituteError(null);
      return;
    }
    let cancelled = false;
    const loadSubstitute = async () => {
      setSubstituteError(null);
      setSubstituteAdj(null);
      setStudents([]);
      setPresentIds(new Set());
      setActiveStudentId(null);
      const adjRes = await fetchFacultyAdjustmentsSafe({
        adjustmentId: adjustmentIdParam,
        facultyId,
        statuses: ['ACCEPTED'],
      });
      if (cancelled) return;
      if (adjRes.migrationPending) {
        setSubstituteError('Date-wise faculty adjustments require Migration 042/043 to be applied.');
        setStudents([]);
        return;
      }
      if (adjRes.error) {
        setSubstituteError(adjRes.error);
        setStudents([]);
        return;
      }
      const adj = adjRes.data[0] ?? null;
      if (!adj || adj.status !== 'ACCEPTED' || adj.replacement_faculty_id !== facultyId) {
        setSubstituteError('Unauthorized: No accepted adjustment assigns this lecture to your account.');
        setStudents([]);
        return;
      }
      const tt = getSingleRel(adj.timetable);
      if (!tt) {
        setSubstituteError('Linked timetable lecture could not be loaded.');
        setStudents([]);
        return;
      }

      const { data: stuData, error: stuErr } = await supabase.rpc('get_adjusted_lecture_students', {
        p_adjustment_id: adj.id,
      });
      if (cancelled) return;
      if (stuErr) {
        setSubstituteError(sanitizeErrorMessage(stuErr, 'Unable to load students for this adjusted lecture.'));
        setStudents([]);
        return;
      }

      setSubstituteAdj(adj);
      setLectureDate(adj.adjustment_date);
      setStartTime(tt.start_time.slice(0, 5));
      setEndTime(tt.end_time.slice(0, 5));
      const list = ((stuData ?? []) as { id: string; roll_no: string; name: string }[])
        .map(({ id, roll_no, name }) => ({ id, roll_no, name: name || '—' }))
        .sort((a, b) => a.roll_no.localeCompare(b.roll_no, undefined, { numeric: true, sensitivity: 'base' }));
      setStudents(list);
      setPresentIds(new Set());
      setActiveStudentId(list[0]?.id ?? null);
    };
    loadSubstitute();
    return () => {
      cancelled = true;
    };
  }, [adjustmentIdParam, facultyId, role]);

  // Load students (id, roll_no, name) strictly scoped to the selected Branch, Class, Year & Semester allocation
  useEffect(() => {
    if (adjustmentIdParam) return;
    if (!selectedAlloc) {
      setStudents([]);
      setPresentIds(new Set());
      setActiveStudentId(null);
      return;
    }
    let cancelled = false;
    const fetchClassStudents = async () => {
      setError(null);
      const { data, error: studErr } = await fetchAllPages<{
        id: string;
        roll_no: string;
        name: string;
        year: string;
        semester: string;
        status?: string | null;
      }>((from, to) => {
        let q = supabase
          .from('students')
          .select('id,roll_no,name,year,semester,status')
          .eq('branch', selectedAlloc.branch)
          .eq('class_name', selectedAlloc.class_name);
        if (selectedAlloc.branch_id) {
          q = q.eq('branch_id', selectedAlloc.branch_id);
        } else if (selectedAlloc.academic_level) {
          q = q.eq('academic_level', selectedAlloc.academic_level);
        }
        return q.order('roll_no').order('id').range(from, to);
      });
      if (cancelled) return;

      if (studErr) {
        setError(sanitizeErrorMessage(studErr, 'Failed to load student roll numbers.'));
      } else {
        const filtered = (data ?? [])
          .filter(
            (st) =>
              (!st.status || String(st.status).toUpperCase() === 'ACTIVE') &&
              matchesYearFilter(st.year, selectedAlloc.year) &&
              matchesSemesterFilter(st.semester, selectedAlloc.semester)
          )
          .map(({ id, roll_no, name }) => ({ id, roll_no, name: name || '—' }))
          .sort((a, b) => a.roll_no.localeCompare(b.roll_no, undefined, { numeric: true, sensitivity: 'base' }));
        setStudents(filtered);
        setPresentIds(new Set());
        setActiveStudentId(filtered[0]?.id ?? null);
      }
    };
    fetchClassStudents();
    return () => {
      cancelled = true;
    };
  }, [selectedAlloc, adjustmentIdParam]);

  const toggleRollNumber = useCallback((studentId: string) => {
    setActiveStudentId(studentId);
    setPresentIds((prev) => {
      const next = new Set(prev);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
  }, []);

  const handleFocusStudent = useCallback((studentId: string) => {
    setActiveStudentId(studentId);
  }, []);

  const handleCheckLocation = async () => {
    setCheckingGeo(true);
    setError(null);
    const res = await verifyCampusLocation();
    setGeoStatus(res);
    setCheckingGeo(false);
    if (!res.allowed) {
      setError(res.reason ?? 'Outside campus boundary.');
    }
  };

  const handleSaveAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveLockRef.current || saving) return;
    setError(null);
    setSuccess(null);

    // Substitute lecture attendance mode (strict server-side authorization via RPC)
    if (adjustmentIdParam) {
      if (!facultyId || !substituteAdj || substituteError) {
        setError(substituteError || 'Accepted substitute lecture authorization is required.');
        return;
      }
      if (students.length === 0) {
        setError('No active students found for this adjusted lecture.');
        return;
      }
      saveLockRef.current = true;
      setSaving(true);
      try {
        const geo = await verifyCampusLocation();
        setGeoStatus(geo);
        if (!geo.allowed || geo.lat === undefined || geo.lng === undefined) {
          setError(geo.reason ?? 'Attendance blocked: you must be inside campus to record attendance.');
          return;
        }
        const attendanceEntries = students.map((s) => ({
          student_id: s.id,
          status: presentIds.has(s.id) ? 'PRESENT' : 'ABSENT',
        }));
        const { data: subSessionId, error: subErr } = await supabase.rpc(
          'save_substitute_theory_attendance_atomic',
          {
            p_adjustment_id: substituteAdj.id,
            p_faculty_lat: geo.lat,
            p_faculty_lng: geo.lng,
            p_records: attendanceEntries,
          }
        );
        if (subErr || !subSessionId) {
          setError(sanitizeErrorMessage(subErr, 'Failed to save substitute lecture attendance.'));
          return;
        }
        setSuccess(
          `Substitute attendance saved: ${presentIds.size} Present, ${students.length - presentIds.size} Absent.`
        );
        setSelectedSessionId(String(subSessionId));
        await loadFacultyAndReports();
      } finally {
        saveLockRef.current = false;
        setSaving(false);
      }
      return;
    }

    if (!facultyId || !selectedAlloc) {
      setError('Please select Branch, Class, and Subject.');
      return;
    }
    if (!isSubjectAllowedInSection(selectedAlloc.subject_type, 'THEORY')) {
      setError('Selected subject is not assigned for Theory attendance.');
      return;
    }
    const comboCheck = validateYearSemesterCombination(selectedAlloc.year, selectedAlloc.semester, semesters, {
      academicLevel: selectedAlloc.academic_level ?? facultyLevel,
    });
    if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
      setError(comboCheck.error || 'Selected allocation does not have a valid Academic Year and Semester.');
      return;
    }
    if (!lectureDate || !/^\d{4}-\d{2}-\d{2}$/.test(lectureDate)) {
      setError('Please select a valid Lecture Date.');
      return;
    }
    if (!startTime || !endTime || endTime <= startTime) {
      setError('Please select a valid Lecture Start Time and End Time (End Time must be after Start Time).');
      return;
    }
    if (students.length === 0) {
      setError('No students found for the selected Branch and Class.');
      return;
    }

    saveLockRef.current = true;
    setSaving(true);
    try {

      // 1. Campus Geofencing verification
      const geo = await verifyCampusLocation();
      setGeoStatus(geo);
      if (!geo.allowed || geo.lat === undefined || geo.lng === undefined) {
        setError(geo.reason ?? 'Attendance blocked: you must be inside campus to record attendance.');
        setSaving(false);
        return;
      }

      // 2. Duplicate lecture check
      let dupQuery = supabase
        .from('theory_attendance_sessions')
        .select('id')
        .eq('faculty_id', facultyId)
        .eq('branch', selectedAlloc.branch)
        .eq('class_name', selectedAlloc.class_name)
        .eq('subject_name', selectedAlloc.subject_name)
        .eq('lecture_date', lectureDate)
        .eq('start_time', startTime)
        .eq('end_time', endTime);
      if (selectedAlloc.branch_id) {
        dupQuery = dupQuery.eq('branch_id', selectedAlloc.branch_id);
      }
      const { data: existingSess, error: dupErr } = await dupQuery.maybeSingle();

      if (dupErr) {
        setError(sanitizeErrorMessage(dupErr, 'Unable to verify existing lecture session.'));
        setSaving(false);
        return;
      }

      if (existingSess) {
        setError('Attendance for this exact lecture (Branch, Class, Subject, Date, Time) has already been recorded.');
        setSaving(false);
        return;
      }

      // 3. Create session & records atomically via migration 031 RPC when available
      const attendanceEntries = students.map((s) => ({
        student_id: s.id,
        status: presentIds.has(s.id) ? 'PRESENT' : 'ABSENT',
      }));

      const { data: atomicSessionId, error: atomicErr } = await supabase.rpc('save_theory_attendance_atomic', {
        p_faculty_id: facultyId,
        p_subject_allocation_id: selectedAlloc.id,
        p_subject_id: selectedAlloc.subject_id ?? null,
        p_subject_name: selectedAlloc.subject_name,
        p_year: comboCheck.year,
        p_branch: selectedAlloc.branch,
        p_branch_id: selectedAlloc.branch_id ?? null,
        p_academic_level: selectedAlloc.academic_level ?? null,
        p_semester: comboCheck.semester,
        p_class_name: selectedAlloc.class_name,
        p_lecture_date: lectureDate,
        p_start_time: startTime,
        p_end_time: endTime,
        p_faculty_lat: geo.lat,
        p_faculty_lng: geo.lng,
        p_records: attendanceEntries,
      });

      if (!atomicErr && atomicSessionId) {
        setSaving(false);
        setSuccess(
          `Attendance saved: ${presentIds.size} Present, ${students.length - presentIds.size} Absent.`
        );
        setSelectedSessionId(String(atomicSessionId));
        await loadFacultyAndReports();
        return;
      }

      if (atomicErr && !isRpcMissingError(atomicErr, 'save_theory_attendance_atomic')) {
        setSaving(false);
        setError(sanitizeErrorMessage(atomicErr, 'Failed to save attendance session.'));
        return;
      }

      // Fallback when migration 031 is not yet applied
      const { data: sessionRow, error: sessErr } = await mutateWithOptionalScope(
        {
          faculty_id: facultyId,
          subject_allocation_id: selectedAlloc.id,
          subject_name: selectedAlloc.subject_name,
          year: comboCheck.year,
          branch: selectedAlloc.branch,
          semester: comboCheck.semester,
          class_name: selectedAlloc.class_name,
          lecture_date: lectureDate,
          start_time: startTime,
          end_time: endTime,
          faculty_lat: geo.lat,
          faculty_lng: geo.lng,
        },
        { branchId: selectedAlloc.branch_id, academicLevel: selectedAlloc.academic_level },
        async (payload) =>
          await mutateWithOptionalFields(
            payload,
            { subject_id: selectedAlloc.subject_id ?? null },
            async (withSubPayload) =>
              await supabase
                .from('theory_attendance_sessions')
                .insert(withSubPayload)
                .select('id')
                .single()
          )
      );

      if (sessErr || !sessionRow) {
        setError(sanitizeErrorMessage(sessErr, 'Failed to save attendance session.'));
        setSaving(false);
        return;
      }

      // 4. Save selected as PRESENT and remaining as ABSENT
      const payload = attendanceEntries.map((entry) => ({
        session_id: sessionRow.id,
        student_id: entry.student_id,
        status: entry.status,
      }));

      const { error: recErr } = await supabase.from('theory_attendance_records').insert(payload);
      if (recErr) {
        const { error: rbErr } = await supabase.from('theory_attendance_sessions').delete().eq('id', sessionRow.id);
        setSaving(false);
        setError(
          rbErr
            ? `${sanitizeErrorMessage(recErr, 'Failed to save attendance records.')} Rollback also failed; please notify HOD/Admin.`
            : sanitizeErrorMessage(recErr, 'Failed to save attendance records. Session was rolled back.')
        );
        return;
      }
      setSaving(false);

      setSuccess(
        `Attendance saved: ${presentIds.size} Present, ${students.length - presentIds.size} Absent.`
      );
      setSelectedSessionId(sessionRow.id);
      await loadFacultyAndReports();
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  // Report computations
  const recordsBySession = useMemo(() => {
    const map = new Map<string, any[]>();
    records.forEach((r) => {
      const arr = map.get(r.session_id) ?? [];
      arr.push(r);
      map.set(r.session_id, arr);
    });
    return map;
  }, [records]);

  const filteredReportSessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          matchesYearFilter(s.year, reportYear) &&
          matchesSemesterFilter(s.semester, reportSemester)
      ),
    [sessions, reportYear, reportSemester]
  );

  const selectedLectureSession = useMemo(
    () => filteredReportSessions.find((s) => s.id === selectedSessionId) ?? null,
    [filteredReportSessions, selectedSessionId]
  );

  const lectureWiseRows = useMemo(() => {
    if (!selectedLectureSession) return [];
    const recs = recordsBySession.get(selectedLectureSession.id) ?? [];
    return [...recs]
      .sort((a, b) =>
        String(a.student?.roll_no ?? '').localeCompare(String(b.student?.roll_no ?? ''), undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      )
      .map((r) => ({
        roll_no: r.student?.roll_no ?? '-',
        student_name: r.student?.name ?? '-',
        status: r.status,
      }));
  }, [selectedLectureSession, recordsBySession]);

  const lectureTotals = useMemo(() => {
    const present = lectureWiseRows.filter((r) => r.status === 'PRESENT').length;
    return {
      total: lectureWiseRows.length,
      present,
      absent: lectureWiseRows.length - present,
    };
  }, [lectureWiseRows]);

  const dayWiseRows = useMemo(() => {
    const rows: {
      date: string;
      time: string;
      subject: string;
      class_info: string;
      roll_no: string;
      student_name: string;
      status: string;
    }[] = [];
    filteredReportSessions
      .filter((s) => s.lecture_date === reportDate)
      .forEach((s) => {
        const recs = [...(recordsBySession.get(s.id) ?? [])].sort((a, b) =>
          String(a.student?.roll_no ?? '').localeCompare(String(b.student?.roll_no ?? ''), undefined, {
            numeric: true,
            sensitivity: 'base',
          })
        );
        recs.forEach((r) => {
          rows.push({
            date: s.lecture_date,
            time: `${s.start_time} - ${s.end_time}`,
            subject: s.subject_name,
            class_info: `${s.branch} ${formatSemesterLabel(s.semester, semesters, 'short')} ${s.class_name}`,
            roll_no: r.student?.roll_no ?? '-',
            student_name: r.student?.name ?? '-',
            status: r.status,
          });
        });
      });
    return rows;
  }, [filteredReportSessions, recordsBySession, reportDate, semesters]);

  const weekBounds = useMemo(() => getWeekBounds(reportWeekDate), [reportWeekDate]);

  const weekWiseRows = useMemo(() => {
    const rows: {
      date: string;
      time: string;
      subject: string;
      class_info: string;
      roll_no: string;
      student_name: string;
      status: string;
    }[] = [];
    filteredReportSessions
      .filter((s) => s.lecture_date >= weekBounds.start && s.lecture_date <= weekBounds.end)
      .forEach((s) => {
        const recs = [...(recordsBySession.get(s.id) ?? [])].sort((a, b) =>
          String(a.student?.roll_no ?? '').localeCompare(String(b.student?.roll_no ?? ''), undefined, {
            numeric: true,
            sensitivity: 'base',
          })
        );
        recs.forEach((r) => {
          rows.push({
            date: s.lecture_date,
            time: `${s.start_time} - ${s.end_time}`,
            subject: s.subject_name,
            class_info: `${s.branch} ${formatSemesterLabel(s.semester, semesters, 'short')} ${s.class_name}`,
            roll_no: r.student?.roll_no ?? '-',
            student_name: r.student?.name ?? '-',
            status: r.status,
          });
        });
      });
    return rows;
  }, [filteredReportSessions, recordsBySession, weekBounds, semesters]);

  const activePdfConfig = useMemo(() => {
    if (reportType === 'LECTURE') {
      const subtitle = selectedLectureSession
        ? `${selectedLectureSession.branch} ${selectedLectureSession.class_name} | ${selectedLectureSession.subject_name} | ${selectedLectureSession.lecture_date} ${selectedLectureSession.start_time}-${selectedLectureSession.end_time} | Present: ${lectureTotals.present}, Absent: ${lectureTotals.absent}`
        : '';
      return {
        title: 'Lecture-wise Attendance Report',
        subtitle,
        columns: ['Roll Number', 'Student Name', 'Status', 'Subject', 'Date', 'Lecture Time'],
        rows: lectureWiseRows.map((r) => [
          r.roll_no,
          r.student_name,
          r.status,
          selectedLectureSession?.subject_name ?? '-',
          selectedLectureSession?.lecture_date ?? '-',
          selectedLectureSession ? `${selectedLectureSession.start_time} - ${selectedLectureSession.end_time}` : '-',
        ]),
        filename: 'lecture_wise_attendance_report',
      };
    }
    if (reportType === 'DAY') {
      const present = dayWiseRows.filter((r) => r.status === 'PRESENT').length;
      return {
        title: 'Day-wise Attendance Report',
        subtitle: `Date: ${reportDate} | Present: ${present}, Absent: ${dayWiseRows.length - present}`,
        columns: ['Roll Number', 'Student Name', 'Status', 'Subject', 'Branch / Class', 'Date', 'Lecture Time'],
        rows: dayWiseRows.map((r) => [r.roll_no, r.student_name, r.status, r.subject, r.class_info, r.date, r.time]),
        filename: `day_wise_attendance_${reportDate}`,
      };
    }
    const present = weekWiseRows.filter((r) => r.status === 'PRESENT').length;
    return {
      title: 'Week-wise Attendance Report',
      subtitle: `Week: ${weekBounds.start} to ${weekBounds.end} | Present: ${present}, Absent: ${weekWiseRows.length - present}`,
      columns: ['Roll Number', 'Student Name', 'Status', 'Subject', 'Branch / Class', 'Date', 'Lecture Time'],
      rows: weekWiseRows.map((r) => [r.roll_no, r.student_name, r.status, r.subject, r.class_info, r.date, r.time]),
      filename: `week_wise_attendance_${weekBounds.start}`,
    };
  }, [
    reportType,
    selectedLectureSession,
    lectureTotals,
    lectureWiseRows,
    reportDate,
    dayWiseRows,
    weekBounds,
    weekWiseRows,
  ]);

  const handleExportExcel = () => {
    setError(null);
    void downloadTableExcel({
      title: activePdfConfig.title,
      filtersSummary: activePdfConfig.subtitle,
      columns: activePdfConfig.columns,
      rows: activePdfConfig.rows,
      filename: activePdfConfig.filename,
      sheetName: 'Attendance',
    }).catch((err) => setError(sanitizeErrorMessage(err, 'Failed to export attendance Excel report.')));
  };

  const corrSessionRecords = useMemo(() => {
    if (!corrSessionId) return [];
    return [...(recordsBySession.get(corrSessionId) ?? [])].sort((a, b) =>
      String(a.student?.roll_no ?? '').localeCompare(String(b.student?.roll_no ?? ''), undefined, {
        numeric: true,
        sensitivity: 'base',
      })
    );
  }, [corrSessionId, recordsBySession]);

  const activeStudent = useMemo(
    () => students.find((s) => s.id === activeStudentId) ?? students[0] ?? null,
    [students, activeStudentId]
  );

  const selectedCorrRecord = useMemo(
    () => corrSessionRecords.find((r) => r.id === corrRecordId) ?? null,
    [corrSessionRecords, corrRecordId]
  );

  const filteredCorrectionRequests = useMemo(() => {
    if (corrFilter === 'ALL') return correctionRequests;
    return correctionRequests.filter((c) => c.status === corrFilter);
  }, [correctionRequests, corrFilter]);

  const handleSubmitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (corrLockRef.current || submittingCorr) return;
    setError(null);
    setSuccess(null);

    if (!facultyId || !corrSessionId || !selectedCorrRecord) {
      setError('Please select a saved lecture and student Roll Number.');
      return;
    }
    if (corrRequestedStatus === selectedCorrRecord.status) {
      setError('Corrected status must differ from the existing attendance status.');
      return;
    }
    const cleanCorrReason = sanitizeText(corrReason, 500);
    if (!cleanCorrReason) {
      setError('Please enter a correction reason.');
      return;
    }

    const hasPending = correctionRequests.some(
      (c) => c.record_id === selectedCorrRecord.id && c.status === 'PENDING'
    );
    if (hasPending) {
      setError('A pending correction request already exists for this student and lecture.');
      return;
    }

    corrLockRef.current = true;
    setSubmittingCorr(true);
    try {
      const { error: insErr } = await supabase.from('attendance_correction_requests').insert({
        session_id: corrSessionId,
        record_id: selectedCorrRecord.id,
        faculty_id: facultyId,
        student_id: selectedCorrRecord.student_id,
        original_status: selectedCorrRecord.status,
        requested_status: corrRequestedStatus,
        reason: cleanCorrReason,
        status: 'PENDING',
      });

      if (insErr) {
        setError(sanitizeErrorMessage(insErr, 'Failed to submit attendance correction request.'));
        return;
      }

      setSuccess('Attendance correction request submitted to HOD for approval.');
      setCorrRecordId('');
      setCorrReason('');
      await loadFacultyAndReports();
    } finally {
      corrLockRef.current = false;
      setSubmittingCorr(false);
    }
  };

  if (role !== 'FACULTY') return <p className="alert-error">Access denied.</p>;

  const presentCount = presentIds.size;
  const absentCount = students.length - presentCount;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Faculty Theory Attendance"
        subtitle="Mark lecture attendance, export reports, and request corrections."
        backTo="/faculty"
        backLabel="Back to Dashboard"
      />

      <SemesterMigrationNotice show={semMigrationPending} />

      {error && (
        <p role="alert" className="no-print alert-error">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="no-print alert-success">
          {success}
        </p>
      )}

      {/* Campus Location Verification */}
      <div className="no-print card-fintech flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="section-title">Campus Location Verification</h2>
          <p className="text-xs text-[#475569] dark:text-[#B8C7E8] mt-0.5">
            {geoStatus
              ? geoStatus.allowed
                ? `Verified inside campus (${geoStatus.distanceMeters}m from campus center).`
                : geoStatus.reason
              : 'Verify your current location before saving attendance.'}
          </p>
        </div>
        <button
          type="button"
          onClick={handleCheckLocation}
          disabled={checkingGeo}
          className="btn-fintech disabled:opacity-50"
        >
          {checkingGeo ? 'Checking...' : 'Verify Campus Location'}
        </button>
      </div>

      {loading ? (
        <LoadingSkeleton rows={6} />
      ) : (
        <>
          {/* Roll Number Selection Attendance Form */}
          <form onSubmit={handleSaveAttendance} className="no-print space-y-4 card-fintech">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">
                {adjustmentIdParam
                  ? 'Mark Substitute Lecture Attendance'
                  : 'Mark Lecture Attendance (Select Present Roll Numbers)'}
              </h2>
              {adjustmentIdParam && (
                <Link to="/faculty/attendance" className="btn-inline-action text-xs text-[#2563EB] dark:text-[#00E5FF]">
                  Exit Substitute Mode
                </Link>
              )}
            </div>

            {adjustmentIdParam ? (
              substituteError ? (
                <p role="alert" className="alert-error text-xs sm:text-sm">
                  {substituteError}
                </p>
              ) : substituteAdj ? (() => {
                const subTt = getSingleRel(substituteAdj.timetable);
                const origFac = getSingleRel(substituteAdj.original_faculty)?.name ?? 'Original Faculty';
                const roomName = subTt ? getSingleRel(subTt.classroom)?.name : null;
                return (
                  <div role="status" className="rounded-xl border border-[#00E5FF]/50 bg-[#EFF6FF]/70 p-3.5 text-xs text-[#1D4ED8] dark:border-[#00E5FF]/40 dark:bg-[#172554]/70 dark:text-[#F4F7FF] space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="badge-cyan">Substitute Lecture</span>
                      <span className="font-bold text-sm">{subTt?.subject_name ?? 'Adjusted Lecture'}</span>
                    </div>
                    <p>
                      {subTt
                        ? `${subTt.branch} · ${formatSemesterLabel(subTt.semester, semesters, 'short')} · ${subTt.class_name} · ${substituteAdj.adjustment_date} (${subTt.start_time.slice(0, 5)}–${subTt.end_time.slice(0, 5)})${roomName ? ` · Room ${roomName}` : ''}`
                        : substituteAdj.adjustment_date}
                    </p>
                    <p>
                      Covering for <strong>{origFac}</strong>
                      {substituteAdj.reason ? ` · Reason: ${substituteAdj.reason}` : ''}
                    </p>
                  </div>
                );
              })() : (
                <p role="status" className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                  Verifying substitute lecture authorization...
                </p>
              )
            ) : (
              <>
                {allocations.length === 0 && (
                  <p role="status" className="alert-warn text-xs sm:text-sm">
                    No Theory or Both subjects are currently allocated to you.
                  </p>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label htmlFor="att-branch" className="form-label">1. Branch *</label>
                    <select
                      id="att-branch"
                      required
                      disabled={allocations.length === 0}
                      value={selectedBranch}
                      onChange={(e) => handleBranchChange(e.target.value)}
                      className="w-full disabled:opacity-65"
                    >
                      <option value="">Select Branch</option>
                      {branchOptions.map((b) => (
                        <option key={b.value} value={b.value}>{b.label}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="att-class" className="form-label">2. Class *</label>
                    <select
                      id="att-class"
                      required
                      disabled={allocations.length === 0 || classOptions.length === 0}
                      value={selectedClass}
                      onChange={(e) => handleClassChange(e.target.value)}
                      className="w-full disabled:opacity-65"
                    >
                      <option value="">Select Class</option>
                      {classOptions.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="att-year-sem" className="form-label">3. Year &amp; Semester *</label>
                    <select
                      id="att-year-sem"
                      required
                      disabled={!selectedBranch || !selectedClass || yearSemOptions.length === 0}
                      value={selectedYearSemKey}
                      onChange={(e) => handleYearSemChange(e.target.value)}
                      className="w-full disabled:opacity-65"
                    >
                      <option value="">Select Year &amp; Semester</option>
                      {yearSemOptions.map((ys) => (
                        <option key={ys.key} value={ys.key}>{ys.label}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="att-subject" className="form-label">4. Subject *</label>
                    <select
                      id="att-subject"
                      required
                      disabled={!selectedBranch || !selectedClass || subjectOptions.length === 0}
                      value={selectedAllocId}
                      onChange={(e) => setSelectedAllocId(e.target.value)}
                      className="w-full disabled:opacity-65"
                    >
                      <option value="">Select Subject</option>
                      {subjectOptions.map((a) => (
                        <option key={a.id} value={a.id}>
                          {formatSubjectOptionLabel(a.subject_name, a.subject_code, a.subject_type)} · {`${formatAcademicYearLabel(a.year, 'short')} ${formatSemesterLabel(a.semester, semesters, 'short')}`}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="att-date" className="form-label">Date *</label>
                    <input
                      id="att-date"
                      type="date"
                      required
                      value={lectureDate}
                      onChange={(e) => setLectureDate(e.target.value)}
                      className="w-full"
                    />
                  </div>

                  <div>
                    <label htmlFor="att-start" className="form-label">4. Lecture Start Time *</label>
                    <input
                      id="att-start"
                      type="time"
                      required
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="w-full"
                    />
                  </div>

                  <div>
                    <label htmlFor="att-end" className="form-label">Lecture End Time *</label>
                    <input
                      id="att-end"
                      type="time"
                      required
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="w-full"
                    />
                  </div>
                </div>
              </>
            )}

            {/* Live Counts & Grid Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#CBD5E1] dark:border-[#1E3A8A] pt-3">
              <div className="flex flex-wrap gap-2 text-xs sm:text-sm font-semibold tabular-nums">
                <span className="badge-green">
                  Present: {presentCount}
                </span>
                <span className="badge-rose">
                  Absent: {absentCount}
                </span>
                <span className="badge-amethyst">
                  Total: {students.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setShowNamesInGrid((prev) => !prev)}
                  className="btn-inline-action px-3 text-xs"
                  aria-pressed={showNamesInGrid}
                >
                  {showNamesInGrid ? 'Hide Names' : 'Show Names'}
                </button>
                <button
                  type="button"
                  onClick={() => setPresentIds(new Set(students.map((s) => s.id)))}
                  className="btn-inline-action px-3 text-xs"
                >
                  Select All
                </button>
                <button
                  type="button"
                  onClick={() => setPresentIds(new Set())}
                  className="btn-inline-action px-3 text-xs"
                >
                  Clear All
                </button>
              </div>
            </div>

            {selectedAlloc && students.length > 0 && activeStudent && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs dark:border-[#1E3A8A] dark:bg-[#0D1536]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#64748B] dark:text-[#93C5FD]">Active Roll:</span>
                  <span className="font-bold text-[#0B122C] dark:text-[#EFF6FF] tabular-nums">
                    {activeStudent.roll_no}
                  </span>
                  <span className="text-[#475569] dark:text-[#C7D2FE]">— {activeStudent.name}</span>
                </div>
                <span className={presentIds.has(activeStudent.id) ? 'badge-green' : 'badge-rose'}>
                  {presentIds.has(activeStudent.id) ? 'PRESENT' : 'ABSENT'}
                </span>
              </div>
            )}

            {/* Dynamic Student Roll Number Grid */}
            {students.length === 0 ? (
              <EmptyState
                icon={CheckSquare}
                title="No students found"
                message="No active students are enrolled for the selected Branch, Class, Year, and Semester."
                compact
              />
            ) : (
              <div
                className={
                  showNamesInGrid
                    ? 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5'
                    : 'grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-6 xl:grid-cols-8 2xl:grid-cols-10'
                }
              >
                {students.map((s) => (
                  <RollGridButton
                    key={s.id}
                    studentId={s.id}
                    rollNo={s.roll_no}
                    name={s.name}
                    isPresent={presentIds.has(s.id)}
                    showName={showNamesInGrid}
                    onToggle={toggleRollNumber}
                    onFocusStudent={handleFocusStudent}
                  />
                ))}
              </div>
            )}

            <button
              type="submit"
              disabled={saving || students.length === 0}
              className="btn-fintech disabled:opacity-50"
            >
              {saving ? 'Saving Attendance...' : 'Save Attendance'}
            </button>
          </form>

          {/* Attendance Reports Section */}
          <div className="space-y-4 card-fintech">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="section-title">Attendance Reports</h2>
              <div className="no-print flex flex-wrap items-center gap-2">
                <div className="min-w-[160px]">
                  <AcademicYearSelect
                    id="att-rpt-year"
                    ariaLabel="Filter attendance reports by academic year"
                    mode="filter"
                    value={reportYear}
                    onChange={(nextYear) => {
                      setReportYear(nextYear);
                      const nextSem = resolveSemesterAfterYearChange(
                        reportSemester,
                        nextYear,
                        semesters,
                        'filter',
                        facultyLevel
                      );
                      setReportSemester(nextSem);
                      const nextList = sessions.filter(
                        (s) => matchesYearFilter(s.year, nextYear) && matchesSemesterFilter(s.semester, nextSem)
                      );
                      setSelectedSessionId(nextList[0]?.id ?? '');
                    }}
                    semesters={semesters}
                    academicLevel={facultyLevel}
                    existingValues={sessions.map((s) => s.year)}
                  />
                </div>
                <div className="min-w-[160px]">
                  <SemesterSelect
                    id="att-rpt-sem"
                    ariaLabel="Filter attendance reports by semester"
                    mode="filter"
                    value={reportSemester}
                    onChange={(v) => {
                      setReportSemester(v);
                      const nextList = sessions.filter(
                        (s) => matchesYearFilter(s.year, reportYear) && matchesSemesterFilter(s.semester, v)
                      );
                      setSelectedSessionId(nextList[0]?.id ?? '');
                    }}
                    semesters={semesters}
                    academicYear={reportYear}
                    academicLevel={facultyLevel}
                    existingValues={sessions.filter((s) => matchesYearFilter(s.year, reportYear)).map((s) => s.semester)}
                  />
                </div>
                <select
                  aria-label="Attendance report type"
                  value={reportType}
                  onChange={(e) => setReportType(e.target.value as ReportType)}
                >
                  <option value="LECTURE">Lecture-wise Report</option>
                  <option value="DAY">Day-wise Report</option>
                  <option value="WEEK">Week-wise Report</option>
                </select>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="btn-fintech text-xs sm:text-sm"
                >
                  Export Excel
                </button>
                <PdfPrintButtons
                  title={activePdfConfig.title}
                  subtitle={activePdfConfig.subtitle}
                  columns={activePdfConfig.columns}
                  rows={activePdfConfig.rows}
                  filename={activePdfConfig.filename}
                  academicLevel={
                    reportType === 'LECTURE'
                      ? (selectedLectureSession?.academic_level ?? facultyLevel)
                      : facultyLevel
                  }
                  department={
                    reportType === 'LECTURE'
                      ? (selectedLectureSession?.branch ?? facultyDepartment ?? selectedBranch ?? null)
                      : (facultyDepartment ?? selectedBranch ?? null)
                  }
                  academicYear={
                    reportType === 'LECTURE'
                      ? (selectedLectureSession?.year ?? (reportYear || null))
                      : (reportYear || null)
                  }
                  semester={
                    reportType === 'LECTURE'
                      ? (selectedLectureSession?.semester ?? (reportSemester || null))
                      : (reportSemester || null)
                  }
                  reportClassName={reportType === 'LECTURE' ? (selectedLectureSession?.class_name ?? null) : null}
                  periodLabel={
                    reportType === 'LECTURE'
                      ? selectedLectureSession
                        ? `${selectedLectureSession.lecture_date} (${selectedLectureSession.start_time?.slice(0, 5)}-${selectedLectureSession.end_time?.slice(0, 5)})`
                        : undefined
                      : reportType === 'DAY'
                        ? reportDate
                        : `${weekBounds.start} to ${weekBounds.end}`
                  }
                />
              </div>
            </div>

            {/* A. Lecture-wise Report */}
            {reportType === 'LECTURE' && (
              <div className="space-y-3">
                <div className="no-print">
                  <label htmlFor="att-rpt-session" className="form-label">Select Lecture Session</label>
                  <select
                    id="att-rpt-session"
                    value={selectedSessionId}
                    onChange={(e) => setSelectedSessionId(e.target.value)}
                    className="w-full"
                  >
                    <option value="">Select Lecture Session</option>
                    {filteredReportSessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {`${s.lecture_date} ${s.start_time?.slice(0, 5)}-${s.end_time?.slice(0, 5)} | ${s.branch} ${formatSemesterLabel(s.semester, semesters, 'short')} ${s.class_name} | ${s.subject_name}`}
                      </option>
                    ))}
                  </select>
                </div>

                {selectedLectureSession && (
                  <div className="text-sm space-y-1">
                    <div className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                      {`${selectedLectureSession.branch} - ${selectedLectureSession.class_name} · ${selectedLectureSession.subject_name} · ${selectedLectureSession.lecture_date} (${selectedLectureSession.start_time?.slice(0, 5)} - ${selectedLectureSession.end_time?.slice(0, 5)})`}
                    </div>
                    <div className="text-xs text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                      {`Present: ${lectureTotals.present} · Absent: ${lectureTotals.absent} · Total: ${lectureTotals.total}`}
                    </div>
                  </div>
                )}

                {lectureWiseRows.length === 0 ? (
                  <EmptyState
                    icon={CheckSquare}
                    title="No attendance records for session"
                    message="Select a saved lecture session or record attendance above."
                    compact
                  />
                ) : (
                  <div className="table-shell" role="region" aria-label="Lecture-wise attendance report" tabIndex={0}>
                    <table>
                      <caption className="sr-only">Lecture-wise student attendance report</caption>
                      <thead>
                        <tr>
                          <th scope="col">Roll Number</th>
                          <th scope="col">Student Name</th>
                          <th scope="col">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lectureWiseRows.map((r, idx) => (
                          <tr key={`${r.roll_no}-${idx}`}>
                            <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF] tabular-nums">{r.roll_no}</td>
                            <td className="text-[#0B122C] dark:text-[#EFF6FF]">{r.student_name}</td>
                            <td>
                              <span className={r.status === 'PRESENT' ? 'badge-green' : 'badge-rose'}>
                                {r.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* B. Day-wise Report */}
            {reportType === 'DAY' && (
              <div className="space-y-3">
                <div className="no-print flex flex-wrap items-center gap-2">
                  <label htmlFor="att-day-date" className="form-label !mb-0">Select Date:</label>
                  <input
                    id="att-day-date"
                    type="date"
                    value={reportDate}
                    onChange={(e) => setReportDate(e.target.value)}
                  />
                </div>
                {dayWiseRows.length === 0 ? (
                  <EmptyState
                    icon={CheckSquare}
                    title="No attendance records for date"
                    message={`No lecture sessions found on ${reportDate}.`}
                    compact
                  />
                ) : (
                  <div className="table-shell" role="region" aria-label="Day-wise attendance report" tabIndex={0}>
                    <table className="min-w-[660px]">
                      <caption className="sr-only">Day-wise attendance report</caption>
                      <thead>
                        <tr>
                          <th scope="col">Roll Number</th>
                          <th scope="col">Student Name</th>
                          <th scope="col">Status</th>
                          <th scope="col">Subject</th>
                          <th scope="col">Branch / Class</th>
                          <th scope="col">Date</th>
                          <th scope="col">Lecture Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dayWiseRows.map((r, i) => (
                          <tr key={i}>
                            <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF] tabular-nums">{r.roll_no}</td>
                            <td className="text-[#0B122C] dark:text-[#EFF6FF]">{r.student_name}</td>
                            <td>
                              <span className={r.status === 'PRESENT' ? 'badge-green' : 'badge-rose'}>
                                {r.status}
                              </span>
                            </td>
                            <td className="text-[#475569] dark:text-[#B8C7E8]">{r.subject}</td>
                            <td className="text-[#475569] dark:text-[#B8C7E8]">{r.class_info}</td>
                            <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{r.date}</td>
                            <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{r.time}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* C. Week-wise Report */}
            {reportType === 'WEEK' && (
              <div className="space-y-3">
                <div className="no-print flex flex-wrap items-center gap-2">
                  <label htmlFor="att-week-date" className="form-label !mb-0">Select Any Date in Week:</label>
                  <input
                    id="att-week-date"
                    type="date"
                    value={reportWeekDate}
                    onChange={(e) => setReportWeekDate(e.target.value)}
                  />
                  <span className="text-xs text-[#64748B] dark:text-[#8294BC] tabular-nums">
                    {`(${weekBounds.start} to ${weekBounds.end})`}
                  </span>
                </div>
                {weekWiseRows.length === 0 ? (
                  <EmptyState
                    icon={CheckSquare}
                    title="No attendance records for week"
                    message={`No lecture sessions found between ${weekBounds.start} and ${weekBounds.end}.`}
                    compact
                  />
                ) : (
                  <div className="table-shell" role="region" aria-label="Week-wise attendance report" tabIndex={0}>
                    <table className="min-w-[660px]">
                      <caption className="sr-only">Week-wise attendance report</caption>
                      <thead>
                        <tr>
                          <th scope="col">Roll Number</th>
                          <th scope="col">Student Name</th>
                          <th scope="col">Status</th>
                          <th scope="col">Subject</th>
                          <th scope="col">Branch / Class</th>
                          <th scope="col">Date</th>
                          <th scope="col">Lecture Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {weekWiseRows.map((r, i) => (
                          <tr key={i}>
                            <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF] tabular-nums">{r.roll_no}</td>
                            <td className="text-[#0B122C] dark:text-[#EFF6FF]">{r.student_name}</td>
                            <td>
                              <span className={r.status === 'PRESENT' ? 'badge-green' : 'badge-rose'}>
                                {r.status}
                              </span>
                            </td>
                            <td className="text-[#475569] dark:text-[#B8C7E8]">{r.subject}</td>
                            <td className="text-[#475569] dark:text-[#B8C7E8]">{r.class_info}</td>
                            <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{r.date}</td>
                            <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{r.time}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Attendance Correction Request & History */}
          <div className="no-print space-y-4 card-fintech">
            <h2 className="section-title">Attendance Correction Request (HOD Approval)</h2>
            <form onSubmit={handleSubmitCorrection} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="corr-session" className="form-label">Saved Lecture *</label>
                <select
                  id="corr-session"
                  required
                  value={corrSessionId}
                  onChange={(e) => {
                    setCorrSessionId(e.target.value);
                    setCorrRecordId('');
                  }}
                  className="w-full"
                >
                  <option value="">Select Saved Lecture</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {`${s.lecture_date} ${s.start_time?.slice(0, 5)}-${s.end_time?.slice(0, 5)} | ${s.branch} ${formatSemesterLabel(s.semester, semesters, 'short')} ${s.class_name} | ${s.subject_name}`}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="corr-record" className="form-label">Student Roll No *</label>
                <select
                  id="corr-record"
                  required
                  value={corrRecordId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setCorrRecordId(id);
                    const rec = corrSessionRecords.find((r) => r.id === id);
                    if (rec) {
                      setCorrRequestedStatus(rec.status === 'PRESENT' ? 'ABSENT' : 'PRESENT');
                    }
                  }}
                  className="w-full"
                >
                  <option value="">Select Student Roll No</option>
                  {corrSessionRecords.map((r) => (
                    <option key={r.id} value={r.id}>
                      {`${r.student?.roll_no ?? '-'} — ${r.student?.name ?? '-'} (Current: ${r.status})`}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="corr-status" className="form-label">Corrected Status *</label>
                <select
                  id="corr-status"
                  value={corrRequestedStatus}
                  onChange={(e) => setCorrRequestedStatus(e.target.value as 'PRESENT' | 'ABSENT')}
                  className="w-full"
                >
                  <option value="PRESENT">Corrected Status: PRESENT</option>
                  <option value="ABSENT">Corrected Status: ABSENT</option>
                </select>
              </div>

              <div>
                <label htmlFor="corr-reason" className="form-label">Correction Reason *</label>
                <input
                  id="corr-reason"
                  required
                  maxLength={500}
                  placeholder="Reason for attendance change"
                  value={corrReason}
                  onChange={(e) => setCorrReason(e.target.value)}
                  className="w-full"
                />
              </div>

              <button
                type="submit"
                disabled={submittingCorr}
                className="btn-fintech disabled:opacity-50 sm:col-span-2 lg:col-span-4"
              >
                {submittingCorr ? 'Submitting Request...' : 'Submit Correction Request to HOD'}
              </button>
            </form>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <h3 className="text-sm font-semibold text-[#0B122C] dark:text-[#F4F7FF]">My Correction Request History</h3>
              <select
                aria-label="Filter correction request status"
                value={corrFilter}
                onChange={(e) => setCorrFilter(e.target.value as any)}
              >
                <option value="ALL">All Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="APPROVED">Approved</option>
                <option value="REJECTED">Rejected</option>
              </select>
            </div>

            {filteredCorrectionRequests.length === 0 ? (
              <EmptyState
                icon={ClipboardCheck}
                title="No correction requests"
                message="Submitted attendance correction requests will appear here."
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Correction request history" tabIndex={0}>
                <table className="min-w-[740px]">
                  <caption className="sr-only">Submitted attendance correction request history</caption>
                  <thead>
                    <tr>
                      <th scope="col">Lecture</th>
                      <th scope="col">Roll No</th>
                      <th scope="col">Existing → Requested</th>
                      <th scope="col">Reason</th>
                      <th scope="col">Status</th>
                      <th scope="col">Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCorrectionRequests.map((c) => (
                      <tr key={c.id}>
                        <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                          {c.session
                            ? `${c.session.lecture_date} ${c.session.start_time?.slice(0, 5)}-${c.session.end_time?.slice(0, 5)} | ${c.session.subject_name}`
                            : '-'}
                        </td>
                        <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF] tabular-nums">{c.student?.roll_no ?? '-'}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{`${c.original_status} → ${c.requested_status}`}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{c.reason}</td>
                        <td>
                          <span className={
                            c.status === 'APPROVED'
                              ? 'badge-green'
                              : c.status === 'REJECTED'
                                ? 'badge-rose'
                                : 'badge-amber'
                          }>
                            {c.status}
                          </span>
                        </td>
                        <td className="text-[#64748B] dark:text-[#8294BC]">{c.rejection_remarks ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default FacultyAttendancePage;
