// src/components/timetable/MasterTimetablePanel.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Eye, RefreshCw } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage } from '../../lib/security';
import {
  AcademicLevel,
  BranchRow,
  fetchAllPages,
  fetchBranchesSafe,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
} from '../../lib/hodHelpers';
import {
  fetchPracticalCompletionsSafe,
  fetchPracticalDefaultersSafe,
  getNowInIst,
  PracticalComplianceDefaulterRow,
  PracticalCompletionRow,
} from '../../lib/complianceHelpers';
import { getSingleRel } from '../../lib/adjustmentHelpers';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  SemesterRow,
} from '../../lib/semesterHelpers';
import {
  getAllowedSemesterNumbersForLevel,
  getMasterTimetableStatusMeta,
  getWeekDatesFromAnchor,
  isSemesterAllowedForLevel,
  LectureExecutionStatus,
  MASTER_WEEK_DAYS,
  MasterTimetableSlotRow,
  resolveLectureExecutionStatus,
  STATUS_LEGEND_TEXT,
  TheorySessionStatusRef,
} from '../../lib/masterTimetableHelpers';
import PdfPrintButtons from '../common/PdfPrintButtons';
import PageHeader from '../ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../ui/FeedbackStates';

type AdminViewMode =
  | 'CONSOLIDATED'
  | 'BRANCH'
  | 'SEMESTER'
  | 'CLASS'
  | 'FACULTY'
  | 'SUBJECT';

interface MasterTimetablePanelProps {
  mode: 'HOD' | 'ADMIN';
}

interface ResolvedSlotItem {
  slot: MasterTimetableSlotRow;
  slotDate: string;
  branchLabel: string;
  branchId: string | null;
  level: AcademicLevel | null;
  facultyName: string;
  classroomName: string;
  status: LectureExecutionStatus;
  sourceLabel: string;
}

const MasterTimetablePanel: React.FC<MasterTimetablePanelProps> = ({ mode }) => {
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [slots, setSlots] = useState<MasterTimetableSlotRow[]>([]);
  const [theorySessions, setTheorySessions] = useState<TheorySessionStatusRef[]>([]);
  const [practicalCompletions, setPracticalCompletions] = useState<PracticalCompletionRow[]>([]);
  const [practicalDefaulters, setPracticalDefaulters] = useState<PracticalComplianceDefaulterRow[]>([]);
  const [compliancePending, setCompliancePending] = useState(false);

  const [scheduleMode, setScheduleMode] = useState<'WEEKLY' | 'WEEK_STATUS'>('WEEKLY');
  const [adminWing, setAdminWing] = useState<AcademicLevel>('DEGREE');
  const [adminView, setAdminView] = useState<AdminViewMode>('CONSOLIDATED');
  const [hodLayout, setHodLayout] = useState<'GRID' | 'LIST'>('GRID');

  const [weekAnchorDate, setWeekAnchorDate] = useState<string>(() => getNowInIst().dateIso);
  const [yearFilter, setYearFilter] = useState('');
  const [branchIdFilter, setBranchIdFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [facultyFilter, setFacultyFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [dayFilter, setDayFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | LectureExecutionStatus>('ALL');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const weekInfo = useMemo(() => getWeekDatesFromAnchor(weekAnchorDate), [weekAnchorDate]);

  const baseLoadSeqRef = useRef(0);
  const overlayLoadSeqRef = useRef(0);
  const [overlayReloadKey, setOverlayReloadKey] = useState(0);

  const loadBaseData = useCallback(async (forceRefresh = false) => {
    const seq = ++baseLoadSeqRef.current;
    setLoading(true);
    setError(null);

    const [bRes, semRes] = await Promise.all([
      fetchBranchesSafe(forceRefresh),
      fetchSemestersSafe(forceRefresh),
    ]);
    if (seq !== baseLoadSeqRef.current) return;
    const branchRows = bRes.data;
    setBranches(branchRows);
    setSemesters(semRes.data);

    let scope: HodBranchScope | null = null;
    if (mode === 'HOD') {
      scope = await getCurrentHodScope(branchRows, forceRefresh);
      if (seq !== baseLoadSeqRef.current) return;
      setHodScope(scope);
      if (scope.invalid || (!scope.branchId && !scope.isGroupHod) || (!scope.branchName && !scope.isGroupHod)) {
        setError(scope.error || 'HOD branch assignment could not be resolved.');
        setSlots([]);
        setLoading(false);
        return;
      }
    }

    const ttRes = await fetchAllPages<MasterTimetableSlotRow>((from, to) => {
      let q = supabase
        .from('timetables')
        .select(
          'id,day_of_week,start_time,end_time,subject_name,year,branch,branch_id,academic_level,semester,class_name,faculty_id,classroom_id,faculty:faculty_id(id,name),classroom:classroom_id(id,name)'
        )
        .order('start_time')
        .order('id')
        .range(from, to);
      if (mode === 'HOD' && scope && !scope.isGroupHod && scope.branchId) {
        q = q.eq('branch_id', scope.branchId);
      } else if (mode === 'HOD' && scope?.isGroupHod) {
        const ids = (scope.assignedBranches ?? []).map((b) => b.id);
        if (ids.length > 0) q = q.in('branch_id', ids);
      }
      return q;
    });
    if (seq !== baseLoadSeqRef.current) return;

    const firstErr = bRes.error || semRes.error || ttRes.error;
    if (firstErr) {
      setError(
        bRes.error || semRes.error || sanitizeErrorMessage(ttRes.error, 'Failed to load master timetable.')
      );
      setSlots([]);
      setLoading(false);
      return;
    }
    const rawSlots = ttRes.data ?? [];
    const scopedSlots =
      mode === 'HOD' && scope
        ? rawSlots.filter((s) => matchesHodRecordScope(s, scope!, branchRows))
        : rawSlots;
    setSlots(scopedSlots);
    setLoading(false);
  }, [mode]);

  useEffect(() => {
    void loadBaseData(false);
  }, [loadBaseData]);

  // Separate effect: switching WEEKLY/WEEK_STATUS or week anchor never re-fetches branches/semesters/timetables
  useEffect(() => {
    if (scheduleMode !== 'WEEK_STATUS') {
      setCompliancePending(false);
      setTheorySessions([]);
      setPracticalCompletions([]);
      setPracticalDefaulters([]);
      return;
    }
    if (mode === 'HOD' && (!hodScope || hodScope.invalid || (!hodScope.branchId && !hodScope.isGroupHod))) {
      return;
    }
    const seq = ++overlayLoadSeqRef.current;
    const branchScopeId = mode === 'HOD' && hodScope && !hodScope.isGroupHod && hodScope.branchId ? hodScope.branchId : null;
    const groupBranchIds = mode === 'HOD' && hodScope?.isGroupHod ? (hodScope.assignedBranches ?? []).map((b) => b.id) : null;
    const runOverlay = async () => {
      const [tsRes, pcRes, pdRes] = await Promise.all([
        fetchAllPages<TheorySessionStatusRef>((from, to) => {
          let q = supabase
            .from('theory_attendance_sessions')
            .select('id,lecture_date,start_time,end_time,subject_name,branch,branch_id,academic_level,class_name')
            .gte('lecture_date', weekInfo.monday)
            .lte('lecture_date', weekInfo.saturday)
            .order('lecture_date')
            .order('id')
            .range(from, to);
          if (branchScopeId) q = q.eq('branch_id', branchScopeId);
          else if (groupBranchIds && groupBranchIds.length > 0) q = q.in('branch_id', groupBranchIds);
          return q;
        }),
        fetchPracticalCompletionsSafe(),
        fetchPracticalDefaultersSafe({ branchId: branchScopeId }),
      ]);
      if (seq !== overlayLoadSeqRef.current) return;
      if (tsRes.error) {
        setError(sanitizeErrorMessage(tsRes.error, 'Failed to load weekly attendance overlay.'));
        return;
      }
      setCompliancePending(pcRes.migrationPending || pdRes.migrationPending);
      setTheorySessions(tsRes.data ?? []);
      setPracticalCompletions(
        (pcRes.data ?? []).filter(
          (c) => c.scheduled_date >= weekInfo.monday && c.scheduled_date <= weekInfo.saturday
        )
      );
      setPracticalDefaulters(
        (pdRes.data ?? []).filter(
          (d) => d.scheduled_date >= weekInfo.monday && d.scheduled_date <= weekInfo.saturday
        )
      );
    };
    void runOverlay();
  }, [scheduleMode, weekInfo.monday, weekInfo.saturday, mode, hodScope, overlayReloadKey]);

  const loadData = useCallback(() => {
    void loadBaseData(true);
    if (scheduleMode === 'WEEK_STATUS') setOverlayReloadKey((k) => k + 1);
  }, [loadBaseData, scheduleMode]);

  const activeLevel: AcademicLevel | null =
    mode === 'ADMIN' ? adminWing : hodScope?.academicLevel ?? null;

  const wingBranches = useMemo(() => {
    if (mode === 'HOD') return [];
    return branches.filter((b) => b.academic_level === adminWing);
  }, [mode, branches, adminWing]);

  // Scope base slots strictly by Admin wing (DEGREE vs DIPLOMA) or HOD branch
  const baseScopedSlots = useMemo(() => {
    if (mode === 'HOD') return slots;
    return slots.filter((s) => {
      const resolved = resolveRecordBranch(
        { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
        branches
      );
      const lvl = s.academic_level ?? resolved?.academic_level ?? null;
      if (lvl !== adminWing) return false;
      return isSemesterAllowedForLevel(s.semester, adminWing) || !s.semester;
    });
  }, [mode, slots, branches, adminWing]);

  const yearOptions = useMemo(
    () => Array.from(new Set(baseScopedSlots.map((s) => String(s.year ?? '').trim()).filter(Boolean))).sort(),
    [baseScopedSlots]
  );

  const semesterNumberOptions = useMemo(() => {
    if (mode === 'HOD' && hodScope?.firstYearOnly) {
      const maxSem = hodScope.maxSemester ?? 2;
      return Array.from({ length: maxSem }, (_, i) => i + 1);
    }
    const allowed = activeLevel ? getAllowedSemesterNumbersForLevel(activeLevel) : [1, 2, 3, 4, 5, 6, 7, 8];
    return allowed;
  }, [mode, hodScope?.firstYearOnly, hodScope?.maxSemester, activeLevel]);

  const classOptions = useMemo(
    () => Array.from(new Set(baseScopedSlots.map((s) => String(s.class_name ?? '').trim()).filter(Boolean))).sort(),
    [baseScopedSlots]
  );

  const subjectOptions = useMemo(
    () => Array.from(new Set(baseScopedSlots.map((s) => String(s.subject_name ?? '').trim()).filter(Boolean))).sort(),
    [baseScopedSlots]
  );

  const facultyOptions = useMemo(() => {
    const map = new Map<string, string>();
    baseScopedSlots.forEach((s) => {
      const f = getSingleRel(s.faculty);
      if (s.faculty_id && f?.name) map.set(s.faculty_id, f.name);
    });
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [baseScopedSlots]);

  // Resolve recurring weekly rows directly in WEEKLY mode, or project onto calendar dates in WEEK_STATUS mode
  const resolvedItems = useMemo<ResolvedSlotItem[]>(() => {
    return baseScopedSlots
      .map((slot) => {
        const dayKey = String(slot.day_of_week ?? '').trim() as (typeof MASTER_WEEK_DAYS)[number];
        const rb = resolveRecordBranch(
          { branch_id: slot.branch_id, academic_level: slot.academic_level, branchName: slot.branch },
          branches
        );
        if (scheduleMode === 'WEEKLY') {
          if (!MASTER_WEEK_DAYS.includes(dayKey)) return null;
          return {
            slot,
            slotDate: '',
            branchLabel: rb?.branch_name ?? slot.branch,
            branchId: slot.branch_id ?? rb?.id ?? null,
            level: (slot.academic_level ?? rb?.academic_level ?? null) as AcademicLevel | null,
            facultyName: getSingleRel(slot.faculty)?.name ?? 'Unassigned',
            classroomName: getSingleRel(slot.classroom)?.name ?? '—',
            status: 'UNKNOWN' as LectureExecutionStatus,
            sourceLabel: '',
          };
        }
        const slotDate = weekInfo.byDay[dayKey] ?? '';
        if (!slotDate) return null;
        const statusRes = resolveLectureExecutionStatus({
          slot,
          slotDate,
          theorySessions,
          practicalCompletions,
          practicalDefaulters,
          branches,
        });
        return {
          slot,
          slotDate,
          branchLabel: rb?.branch_name ?? slot.branch,
          branchId: slot.branch_id ?? rb?.id ?? null,
          level: (slot.academic_level ?? rb?.academic_level ?? null) as AcademicLevel | null,
          facultyName: getSingleRel(slot.faculty)?.name ?? 'Unassigned',
          classroomName: getSingleRel(slot.classroom)?.name ?? '—',
          status: statusRes.status,
          sourceLabel: statusRes.sourceLabel,
        };
      })
      .filter((x): x is ResolvedSlotItem => x !== null);
  }, [baseScopedSlots, scheduleMode, weekInfo.byDay, branches, theorySessions, practicalCompletions, practicalDefaulters]);

  const filteredItems = useMemo(() => {
    const dayIdx = (d: string) => {
      const i = MASTER_WEEK_DAYS.indexOf(d as (typeof MASTER_WEEK_DAYS)[number]);
      return i < 0 ? 99 : i;
    };
    return resolvedItems
      .filter((item) => {
        if (yearFilter && !matchesYearFilter(item.slot.year, yearFilter)) return false;
        if (mode === 'ADMIN' && branchIdFilter && item.branchId !== branchIdFilter) return false;
        if (semesterFilter && !matchesSemesterFilter(item.slot.semester, semesterFilter)) return false;
        if (classFilter && item.slot.class_name !== classFilter) return false;
        if (facultyFilter && item.slot.faculty_id !== facultyFilter) return false;
        if (subjectFilter && item.slot.subject_name !== subjectFilter) return false;
        if (dayFilter && item.slot.day_of_week !== dayFilter) return false;
        if (scheduleMode === 'WEEK_STATUS' && statusFilter !== 'ALL' && item.status !== statusFilter) return false;
        return true;
      })
      .sort((a, b) => {
        const dayOrder =
          scheduleMode === 'WEEKLY'
            ? dayIdx(a.slot.day_of_week) - dayIdx(b.slot.day_of_week)
            : a.slotDate.localeCompare(b.slotDate);
        if (mode === 'ADMIN') {
          if (adminView === 'FACULTY') return a.facultyName.localeCompare(b.facultyName) || dayOrder;
          if (adminView === 'SUBJECT') return a.slot.subject_name.localeCompare(b.slot.subject_name) || dayOrder;
          if (adminView === 'SEMESTER') return String(a.slot.semester).localeCompare(String(b.slot.semester), undefined, { numeric: true }) || dayOrder;
          if (adminView === 'CLASS') return a.slot.class_name.localeCompare(b.slot.class_name) || dayOrder;
          if (adminView === 'BRANCH') return a.branchLabel.localeCompare(b.branchLabel) || dayOrder;
        }
        return (
          dayOrder ||
          String(a.slot.start_time).localeCompare(String(b.slot.start_time)) ||
          a.branchLabel.localeCompare(b.branchLabel)
        );
      });
  }, [resolvedItems, mode, scheduleMode, adminView, yearFilter, branchIdFilter, semesterFilter, classFilter, facultyFilter, subjectFilter, dayFilter, statusFilter]);

  const statusCounts = useMemo(
    () => ({
      CONDUCTED: filteredItems.filter((i) => i.status === 'CONDUCTED').length,
      NOT_CONDUCTED: filteredItems.filter((i) => i.status === 'NOT_CONDUCTED').length,
      PENDING: filteredItems.filter((i) => i.status === 'PENDING').length,
      UNKNOWN: filteredItems.filter((i) => i.status === 'UNKNOWN').length,
    }),
    [filteredItems]
  );

  const timeSlots = useMemo(() => {
    const keys = new Set<string>();
    filteredItems.forEach((i) => {
      keys.add(`${i.slot.start_time.slice(0, 5)}–${i.slot.end_time.slice(0, 5)}`);
    });
    return Array.from(keys).sort();
  }, [filteredItems]);

  const visibleDays = useMemo(
    () => (dayFilter ? MASTER_WEEK_DAYS.filter((d) => d === dayFilter) : [...MASTER_WEEK_DAYS]),
    [dayFilter]
  );

  const filterSummary = useMemo(() => {
    const parts: string[] = [
      scheduleMode === 'WEEKLY'
        ? 'Permanent Weekly (Monday–Saturday)'
        : `Week: ${weekInfo.monday} to ${weekInfo.saturday}`,
      mode === 'ADMIN' ? `Wing: ${adminWing} (${adminView})` : hodScope && !hodScope.invalid ? formatHodScopeLabel(hodScope) : 'HOD Branch',
    ];
    if (yearFilter) parts.push(`Year: ${formatAcademicYearLabel(yearFilter, 'short')}`);
    if (mode === 'ADMIN' && branchIdFilter) {
      const b = branches.find((x) => x.id === branchIdFilter);
      if (b) parts.push(`Branch: ${b.branch_name}`);
    }
    if (semesterFilter) parts.push(`Sem: ${semesterFilter}`);
    if (classFilter) parts.push(`Class: ${classFilter}`);
    if (facultyFilter) parts.push(`Faculty: ${facultyOptions.find((f) => f.id === facultyFilter)?.name ?? ''}`);
    if (subjectFilter) parts.push(`Subject: ${subjectFilter}`);
    if (dayFilter) parts.push(`Day: ${dayFilter}`);
    if (scheduleMode === 'WEEK_STATUS' && statusFilter !== 'ALL') parts.push(`Status: ${statusFilter}`);
    return parts.join(' | ');
  }, [scheduleMode, weekInfo, mode, adminWing, adminView, hodScope, yearFilter, branchIdFilter, branches, semesterFilter, classFilter, facultyFilter, facultyOptions, subjectFilter, dayFilter, statusFilter]);

  const exportTitle =
    mode === 'ADMIN'
      ? `${adminWing} ${scheduleMode === 'WEEKLY' ? 'Permanent Weekly' : 'Master'} Timetable (${adminView.replace(/_/g, ' ')})`
      : scheduleMode === 'WEEKLY'
        ? 'HOD Permanent Weekly Timetable'
        : 'HOD Branch Master Timetable';

  const exportColumns =
    scheduleMode === 'WEEKLY'
      ? mode === 'ADMIN'
        ? ['Day', 'Time', 'Branch', 'Sem / Class', 'Subject', 'Faculty', 'Room']
        : ['Day', 'Time', 'Sem / Class', 'Subject', 'Faculty', 'Room']
      : mode === 'ADMIN'
        ? ['Date / Day', 'Time', 'Branch', 'Sem / Class', 'Subject', 'Faculty', 'Room', 'Status', 'Evidence']
        : ['Date / Day', 'Time', 'Sem / Class', 'Subject', 'Faculty', 'Room', 'Status', 'Evidence'];

  const exportRows = filteredItems.map((i) => {
    const timeStr = `${i.slot.start_time.slice(0, 5)}–${i.slot.end_time.slice(0, 5)}`;
    const semCls = `${formatSemesterLabel(i.slot.semester, semesters, 'short')} / ${i.slot.class_name}`;
    if (scheduleMode === 'WEEKLY') {
      return mode === 'ADMIN'
        ? [i.slot.day_of_week, timeStr, i.branchLabel, semCls, i.slot.subject_name, i.facultyName, i.classroomName]
        : [i.slot.day_of_week, timeStr, semCls, i.slot.subject_name, i.facultyName, i.classroomName];
    }
    const meta = getMasterTimetableStatusMeta(i.status);
    return mode === 'ADMIN'
      ? [`${i.slotDate} (${i.slot.day_of_week.slice(0, 3)})`, timeStr, i.branchLabel, semCls, i.slot.subject_name, i.facultyName, i.classroomName, meta.label, i.sourceLabel]
      : [`${i.slotDate} (${i.slot.day_of_week.slice(0, 3)})`, timeStr, semCls, i.slot.subject_name, i.facultyName, i.classroomName, meta.label, i.sourceLabel];
  });

  const switchAdminWing = (wing: AcademicLevel) => {
    setAdminWing(wing);
    setBranchIdFilter('');
    setSemesterFilter('');
    setClassFilter('');
    setFacultyFilter('');
    setSubjectFilter('');
  };

  const summaryParagraph =
    scheduleMode === 'WEEKLY'
      ? `Permanent recurring Monday–Saturday weekly timetable — Total: ${filteredItems.length} slot(s). No calendar dates applied.`
      : `Week ${weekInfo.monday} to ${weekInfo.saturday} — Total: ${filteredItems.length} (CONDUCTED: ${statusCounts.CONDUCTED}, NOT CONDUCTED: ${statusCounts.NOT_CONDUCTED}, PENDING: ${statusCounts.PENDING}, UNKNOWN: ${statusCounts.UNKNOWN}). ${STATUS_LEGEND_TEXT}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title={mode === 'ADMIN' ? 'Master Timetable' : 'Branch Master Timetable'}
        subtitle={
          scheduleMode === 'WEEKLY'
            ? mode === 'ADMIN'
              ? `Read-only permanent recurring Mon–Sat ${adminWing === 'DEGREE' ? 'Degree (Sem 1–8)' : 'Diploma (Sem 1–6)'} weekly timetable.`
              : hodScope && !hodScope.invalid
                ? `${formatHodScopeLabel(hodScope)} · Read-only permanent recurring Mon–Sat weekly timetable.`
                : 'Read-only permanent recurring Mon–Sat weekly timetable.'
            : mode === 'ADMIN'
              ? `Read-only consolidated ${adminWing === 'DEGREE' ? 'Degree (Sem 1–8)' : 'Diploma (Sem 1–6)'} timetable with optional week status overlay.`
              : hodScope && !hodScope.invalid
                ? `${formatHodScopeLabel(hodScope)} · Read-only weekly timetable with optional week status overlay.`
                : 'Read-only branch weekly timetable with optional week status overlay.'
        }
        badge={
          <span className="badge-cyan inline-flex items-center gap-1">
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            {scheduleMode === 'WEEKLY' ? 'Permanent Weekly · Read-Only' : 'Week Status · Read-Only'}
          </span>
        }
        backTo={mode === 'ADMIN' ? '/admin' : '/hod'}
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title={exportTitle}
            subtitle={filterSummary}
            summaryParagraph={summaryParagraph}
            academicLevel={mode === 'ADMIN' ? adminWing : hodScope?.academicLevel ?? 'ALL'}
            branchId={mode === 'HOD' ? hodScope?.branchId ?? null : branchIdFilter || null}
            branches={branches}
            academicYear={yearFilter || null}
            semester={semesterFilter || null}
            reportClassName={classFilter || null}
            periodLabel={scheduleMode === 'WEEKLY' ? 'Permanent Weekly (Mon–Sat)' : `${weekInfo.monday} to ${weekInfo.saturday}`}
            columns={exportColumns}
            rows={exportRows}
            filename={
              mode === 'ADMIN'
                ? `${adminWing.toLowerCase()}_${scheduleMode === 'WEEKLY' ? 'permanent_weekly' : 'master'}_timetable`
                : scheduleMode === 'WEEKLY'
                  ? 'hod_permanent_weekly_timetable'
                  : 'hod_master_timetable'
            }
            orientation="landscape"
          />
        }
      />

      <div className="no-print flex flex-wrap items-center gap-2" role="tablist" aria-label="Timetable schedule mode">
        <button
          type="button"
          role="tab"
          aria-selected={scheduleMode === 'WEEKLY'}
          onClick={() => {
            setScheduleMode('WEEKLY');
            setStatusFilter('ALL');
          }}
          className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-bold transition ${scheduleMode === 'WEEKLY'
            ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
            : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
            }`}
        >
          Permanent Weekly (No Dates)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={scheduleMode === 'WEEK_STATUS'}
          onClick={() => setScheduleMode('WEEK_STATUS')}
          className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-bold transition ${scheduleMode === 'WEEK_STATUS'
            ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
            : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
            }`}
        >
          Week Status Overlay (Dated)
        </button>
      </div>

      {mode === 'ADMIN' && (
        <div role="tablist" aria-label="Degree and Diploma master timetables" className="no-print flex flex-wrap gap-2">
          <button
            type="button"
            role="tab"
            aria-selected={adminWing === 'DEGREE'}
            onClick={() => switchAdminWing('DEGREE')}
            className={`min-h-[42px] rounded-lg px-4 py-2 text-xs font-bold transition ${adminWing === 'DEGREE'
              ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
              : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
              }`}
          >
            Degree Master Timetable (Sem 1–8)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={adminWing === 'DIPLOMA'}
            onClick={() => switchAdminWing('DIPLOMA')}
            className={`min-h-[42px] rounded-lg px-4 py-2 text-xs font-bold transition ${adminWing === 'DIPLOMA'
              ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
              : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
              }`}
          >
            Diploma Master Timetable (Sem 1–6)
          </button>
        </div>
      )}

      {scheduleMode === 'WEEK_STATUS' && compliancePending && (
        <p role="status" className="alert-warn text-xs">
          Practical completion/defaulter tables (`Migration 043`) are not deployed yet. Practical slots without verified records show as UNKNOWN (GREY).
        </p>
      )}
      {error && <p role="alert" className="alert-error text-xs">{error}</p>}

      {/* Status Legend & KPI Summary (Optional Week Status Overlay Only) */}
      {scheduleMode === 'WEEK_STATUS' && (
        <div className="card-fintech space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-3 dark:border-emerald-500/40 dark:bg-emerald-950/30">
              <div className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300">CONDUCTED (GREEN)</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-emerald-900 dark:text-emerald-200">{statusCounts.CONDUCTED}</div>
            </div>
            <div className="rounded-xl border border-rose-300 bg-rose-50/70 p-3 dark:border-rose-500/40 dark:bg-rose-950/30">
              <div className="text-[11px] font-bold text-rose-800 dark:text-rose-300">NOT CONDUCTED (RED)</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-rose-900 dark:text-rose-200">{statusCounts.NOT_CONDUCTED}</div>
            </div>
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3 dark:border-amber-500/40 dark:bg-amber-950/30">
              <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300">PENDING (YELLOW)</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-amber-900 dark:text-amber-200">{statusCounts.PENDING}</div>
            </div>
            <div className="rounded-xl border border-slate-300 bg-slate-50/80 p-3 dark:border-slate-500/40 dark:bg-slate-800/50">
              <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300">UNKNOWN (GREY)</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">{statusCounts.UNKNOWN}</div>
            </div>
          </div>
          <p className="text-[11px] text-[#475569] dark:text-[#B8C7E8]">{STATUS_LEGEND_TEXT}</p>
        </div>
      )}

      {/* Filters & View Modes */}
      <div className="no-print card-fintech space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Master timetable display view">
            {mode === 'ADMIN'
              ? (
                [
                  ['CONSOLIDATED', 'Consolidated Grid'],
                  ['BRANCH', 'Branch-Wise'],
                  ['SEMESTER', 'Semester-Wise'],
                  ['CLASS', 'Class-Wise'],
                  ['FACULTY', 'Faculty-Wise'],
                  ['SUBJECT', 'Subject-Wise'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={adminView === k}
                  onClick={() => setAdminView(k)}
                  className={`min-h-[36px] rounded-lg px-2.5 py-1 text-xs font-semibold transition ${adminView === k
                    ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
                    : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                    }`}
                >
                  {lbl}
                </button>
              ))
              : (
                [
                  ['GRID', 'Weekly Grid'],
                  ['LIST', 'List View'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={hodLayout === k}
                  onClick={() => setHodLayout(k)}
                  className={`min-h-[36px] rounded-lg px-3 py-1 text-xs font-semibold transition ${hodLayout === k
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
            aria-label="Refresh master timetable"
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-[#475569] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {scheduleMode === 'WEEK_STATUS' && (
            <div>
              <label htmlFor="mtt-week" className="form-label text-[11px]">Week Containing Date</label>
              <input
                id="mtt-week"
                type="date"
                value={weekAnchorDate}
                onChange={(e) => setWeekAnchorDate(e.target.value)}
                className="w-full text-xs"
              />
            </div>
          )}
          <div>
            <label htmlFor="mtt-year" className="form-label text-[11px]">Academic Year</label>
            <select id="mtt-year" value={yearFilter} onChange={(e) => setYearFilter(e.target.value)} className="w-full text-xs">
              <option value="">All Years</option>
              {yearOptions.map((y) => <option key={y} value={y}>{formatAcademicYearLabel(y, 'short')}</option>)}
            </select>
          </div>
          {mode === 'ADMIN' && (
            <div>
              <label htmlFor="mtt-branch" className="form-label text-[11px]">Branch ({adminWing})</label>
              <select id="mtt-branch" value={branchIdFilter} onChange={(e) => setBranchIdFilter(e.target.value)} className="w-full text-xs">
                <option value="">All {adminWing} Branches</option>
                {wingBranches.map((b) => <option key={b.id} value={b.id}>{b.branch_name}</option>)}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="mtt-sem" className="form-label text-[11px]">Semester</label>
            <select id="mtt-sem" value={semesterFilter} onChange={(e) => setSemesterFilter(e.target.value)} className="w-full text-xs">
              <option value="">All Semesters</option>
              {semesterNumberOptions.map((n) => <option key={n} value={String(n)}>Semester {n}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="mtt-class" className="form-label text-[11px]">Class / Division</label>
            <select id="mtt-class" value={classFilter} onChange={(e) => setClassFilter(e.target.value)} className="w-full text-xs">
              <option value="">All Classes</option>
              {classOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="mtt-fac" className="form-label text-[11px]">Faculty</label>
            <select id="mtt-fac" value={facultyFilter} onChange={(e) => setFacultyFilter(e.target.value)} className="w-full text-xs">
              <option value="">All Faculty</option>
              {facultyOptions.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="mtt-sub" className="form-label text-[11px]">Subject</label>
            <select id="mtt-sub" value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)} className="w-full text-xs">
              <option value="">All Subjects</option>
              {subjectOptions.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="mtt-day" className="form-label text-[11px]">Day</label>
            <select id="mtt-day" value={dayFilter} onChange={(e) => setDayFilter(e.target.value)} className="w-full text-xs">
              <option value="">All Days</option>
              {MASTER_WEEK_DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
          {scheduleMode === 'WEEK_STATUS' && (
            <div>
              <label htmlFor="mtt-status" className="form-label text-[11px]">Conducted Status</label>
              <select id="mtt-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as 'ALL' | LectureExecutionStatus)} className="w-full text-xs">
                <option value="ALL">All Statuses</option>
                <option value="CONDUCTED">CONDUCTED (Green)</option>
                <option value="NOT_CONDUCTED">NOT CONDUCTED (Red)</option>
                <option value="PENDING">PENDING (Yellow)</option>
                <option value="UNKNOWN">UNKNOWN (Grey)</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Main Grid / List Output */}
      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon={Calendar}
          title="No timetable lectures found"
          message={scheduleMode === 'WEEKLY' ? 'Adjust filters to view recurring weekly lectures.' : 'Adjust filters or selected week date.'}
          compact
        />
      ) : (mode === 'HOD' && hodLayout === 'GRID') || (mode === 'ADMIN' && adminView === 'CONSOLIDATED') ? (
        <div className="table-shell" role="region" aria-label={exportTitle} tabIndex={0}>
          <table className="min-w-[980px]">
            <caption className="sr-only">{exportTitle} weekly grid</caption>
            <thead>
              <tr>
                <th scope="col" className="whitespace-nowrap">Time Slot</th>
                {visibleDays.map((day) => (
                  <th key={day} scope="col" className="min-w-[165px]">
                    <div>{day}</div>
                    {scheduleMode === 'WEEK_STATUS' && (
                      <div className="text-[11px] font-normal tabular-nums text-[#64748B] dark:text-[#93C5FD]">
                        {weekInfo.byDay[day]}
                      </div>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {timeSlots.map((ts) => (
                <tr key={ts}>
                  <td className="tabular-nums font-bold whitespace-nowrap align-top text-xs">
                    {ts}
                  </td>
                  {visibleDays.map((day) => {
                    const cellItems = filteredItems.filter(
                      (i) =>
                        i.slot.day_of_week === day &&
                        `${i.slot.start_time.slice(0, 5)}–${i.slot.end_time.slice(0, 5)}` === ts
                    );
                    return (
                      <td key={day} className="align-top p-2">
                        {cellItems.length === 0 ? (
                          <span className="text-xs text-[#94A3B8]">—</span>
                        ) : (
                          <div className="space-y-1.5">
                            {cellItems.map((ci) => {
                              const meta = getMasterTimetableStatusMeta(ci.status);
                              const cardClass =
                                scheduleMode === 'WEEKLY'
                                  ? 'border-[#CBD5E1] bg-[#F8FAFC] dark:border-[#3B82F6]/25 dark:bg-[#111B40]/70'
                                  : meta.cellClass;
                              return (
                                <div
                                  key={`${ci.slot.id}-${ci.slotDate || 'weekly'}`}
                                  className={`rounded-lg border p-2 text-[11px] space-y-0.5 ${cardClass}`}
                                >
                                  <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF] leading-tight">
                                    {ci.slot.subject_name}
                                  </div>
                                  <div className="text-[#475569] dark:text-[#B8C7E8]">
                                    {mode === 'ADMIN' ? `${ci.branchLabel} · ` : ''}
                                    {`Sem-${ci.slot.semester} ${ci.slot.class_name}`}
                                  </div>
                                  <div className="text-[#475569] dark:text-[#B8C7E8]">
                                    {ci.facultyName}{ci.classroomName !== '—' ? ` · ${ci.classroomName}` : ''}
                                  </div>
                                  {scheduleMode === 'WEEK_STATUS' && (
                                    <>
                                      <div className="pt-0.5">
                                        <span className={meta.badgeClass}>{meta.label}</span>
                                      </div>
                                      <div className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                                        {ci.sourceLabel}
                                      </div>
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="table-shell" role="region" aria-label={exportTitle} tabIndex={0}>
          <table className="min-w-[880px]">
            <caption className="sr-only">{exportTitle} list</caption>
            <thead>
              <tr>{exportColumns.map((c) => <th key={c} scope="col">{c}</th>)}</tr>
            </thead>
            <tbody>
              {filteredItems.map((i) => {
                const meta = getMasterTimetableStatusMeta(i.status);
                const statusColIdx = scheduleMode === 'WEEK_STATUS' ? (mode === 'ADMIN' ? 7 : 6) : -1;
                const timeStr = `${i.slot.start_time.slice(0, 5)}–${i.slot.end_time.slice(0, 5)}`;
                const semCls = `${formatSemesterLabel(i.slot.semester, semesters, 'short')} / ${i.slot.class_name}`;
                const rowCells =
                  scheduleMode === 'WEEKLY'
                    ? mode === 'ADMIN'
                      ? [i.slot.day_of_week, timeStr, i.branchLabel, semCls, i.slot.subject_name, i.facultyName, i.classroomName]
                      : [i.slot.day_of_week, timeStr, semCls, i.slot.subject_name, i.facultyName, i.classroomName]
                    : mode === 'ADMIN'
                      ? [
                        `${i.slotDate} (${i.slot.day_of_week.slice(0, 3)})`,
                        timeStr,
                        i.branchLabel,
                        semCls,
                        i.slot.subject_name,
                        i.facultyName,
                        i.classroomName,
                        meta.label,
                        i.sourceLabel,
                      ]
                      : [
                        `${i.slotDate} (${i.slot.day_of_week.slice(0, 3)})`,
                        timeStr,
                        semCls,
                        i.slot.subject_name,
                        i.facultyName,
                        i.classroomName,
                        meta.label,
                        i.sourceLabel,
                      ];
                return (
                  <tr key={`${i.slot.id}-${i.slotDate || 'weekly'}`}>
                    {rowCells.map((val, ci) => (
                      <td
                        key={ci}
                        className={`text-xs ${ci === 0 || ci === 1 || ci === statusColIdx ? 'whitespace-nowrap' : 'min-w-[120px]'
                          }`}
                      >
                        {ci === statusColIdx ? (
                          <span className={meta.badgeClass}>{val}</span>
                        ) : (
                          val
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default MasterTimetablePanel;
