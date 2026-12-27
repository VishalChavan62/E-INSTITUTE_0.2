// src/components/timetable/TimetableReportPanel.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar, RefreshCw } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage } from '../../lib/security';
import { AcademicLevel, BranchRow, fetchAllPages, fetchBranchesSafe, resolveRecordBranch } from '../../lib/adminHelpers';
import { BranchSelect, CourseTypeSelect } from '../common/BranchSubjectSelect';
import PdfPrintButtons from '../common/PdfPrintButtons';
import PageHeader from '../ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../common/SemesterSelect';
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

export type TimetableReportView =
  | 'MULTI_BRANCH'
  | 'BRANCH'
  | 'SEMESTER'
  | 'CLASS'
  | 'FACULTY'
  | 'SUBJECT';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

interface TimetableReportPanelProps {
  mode: 'TTC' | 'ADMIN';
  embedded?: boolean;
}

const TimetableReportPanel: React.FC<TimetableReportPanelProps> = ({ mode, embedded = false }) => {
  const [entries, setEntries] = useState<any[]>([]);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [viewBy, setViewBy] = useState<TimetableReportView>('MULTI_BRANCH');
  const [courseFilter, setCourseFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [branchIdFilter, setBranchIdFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [facultyFilter, setFacultyFilter] = useState('');
  const [dayFilter, setDayFilter] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, ttRes, semRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchAllPages<any>((from, to) =>
        supabase
          .from('timetables')
          .select('id,day_of_week,start_time,end_time,subject_name,year,branch,branch_id,academic_level,semester,class_name,faculty_id,classroom_id,faculty:faculty_id(id,name),classroom:classroom_id(id,name)')
          .order('branch')
          .order('semester')
          .order('class_name')
          .order('day_of_week')
          .order('start_time')
          .order('id')
          .range(from, to)
      ),
      fetchSemestersSafe(),
    ]);

    if (bRes.error || ttRes.error || semRes.error) {
      setError(bRes.error || semRes.error || sanitizeErrorMessage(ttRes.error, 'Failed to load timetable reports.'));
    } else {
      setBranches(bRes.data);
      setEntries(ttRes.data ?? []);
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const effectiveLevel = useMemo<'ALL' | AcademicLevel>(() => {
    if (branchIdFilter) {
      const b = branches.find((x) => x.id === branchIdFilter);
      if (b) return b.academic_level;
    }
    return courseFilter;
  }, [branchIdFilter, branches, courseFilter]);

  const existingYears = useMemo(() => entries.map((e) => e.year), [entries]);
  const existingSemesters = useMemo(
    () => entries.filter((e) => matchesYearFilter(e.year, yearFilter)).map((e) => e.semester),
    [entries, yearFilter]
  );

  const classOptions = useMemo(
    () => Array.from(new Set(entries.map((e) => String(e.class_name ?? '').trim()).filter(Boolean))).sort(),
    [entries]
  );
  const subjectOptions = useMemo(
    () => Array.from(new Set(entries.map((e) => String(e.subject_name ?? '').trim()).filter(Boolean))).sort(),
    [entries]
  );
  const facultyOptions = useMemo(() => {
    const map = new Map<string, string>();
    entries.forEach((e) => {
      if (e.faculty_id && e.faculty?.name) map.set(e.faculty_id, e.faculty.name);
    });
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [entries]);

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      const resolved = resolveRecordBranch(
        { branch_id: e.branch_id, academic_level: e.academic_level, branchName: e.branch },
        branches
      );
      if (courseFilter !== 'ALL') {
        const lvl = e.academic_level ?? resolved?.academic_level ?? null;
        if (lvl !== courseFilter) return false;
      }
      if (branchIdFilter && resolved?.id !== branchIdFilter && e.branch_id !== branchIdFilter) return false;
      if (yearFilter && !matchesYearFilter(e.year, yearFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(e.semester, semesterFilter)) return false;
      if (classFilter && e.class_name !== classFilter) return false;
      if (subjectFilter && e.subject_name !== subjectFilter) return false;
      if (facultyFilter && e.faculty_id !== facultyFilter) return false;
      if (dayFilter && e.day_of_week !== dayFilter) return false;
      return true;
    });
  }, [entries, branches, courseFilter, branchIdFilter, yearFilter, semesterFilter, classFilter, subjectFilter, facultyFilter, dayFilter]);

  const sortedReport = useMemo(() => {
    const copy = [...filtered];
    copy.sort((a, b) => {
      if (viewBy === 'FACULTY') return String(a.faculty?.name ?? '').localeCompare(String(b.faculty?.name ?? ''));
      if (viewBy === 'SUBJECT') return String(a.subject_name ?? '').localeCompare(String(b.subject_name ?? ''));
      if (viewBy === 'SEMESTER') return String(a.semester ?? '').localeCompare(String(b.semester ?? ''), undefined, { numeric: true });
      if (viewBy === 'CLASS') return String(a.class_name ?? '').localeCompare(String(b.class_name ?? ''));
      return (
        String(a.branch ?? '').localeCompare(String(b.branch ?? '')) ||
        String(a.day_of_week ?? '').localeCompare(String(b.day_of_week ?? '')) ||
        String(a.start_time ?? '').localeCompare(String(b.start_time ?? ''))
      );
    });
    return copy;
  }, [filtered, viewBy]);

  const filterSummary = useMemo(() => {
    const parts: string[] = [`View: ${viewBy.replace(/_/g, ' ')}`];
    if (courseFilter !== 'ALL') parts.push(`Level: ${courseFilter}`);
    if (branchIdFilter) {
      const b = branches.find((x) => x.id === branchIdFilter);
      if (b) parts.push(`Branch: ${b.academic_level} ${b.branch_name}`);
    }
    if (yearFilter) parts.push(`Year: ${formatAcademicYearLabel(yearFilter, 'short')}`);
    if (semesterFilter) parts.push(`Sem: ${formatSemesterLabel(semesterFilter, semesters, 'short')}`);
    if (classFilter) parts.push(`Class: ${classFilter}`);
    if (subjectFilter) parts.push(`Subject: ${subjectFilter}`);
    if (facultyFilter) parts.push(`Faculty: ${facultyOptions.find((f) => f.id === facultyFilter)?.name ?? ''}`);
    if (dayFilter) parts.push(`Day: ${dayFilter}`);
    return parts.join(' | ');
  }, [viewBy, courseFilter, branchIdFilter, branches, yearFilter, semesterFilter, semesters, classFilter, subjectFilter, facultyFilter, facultyOptions, dayFilter]);

  const reportColumns =
    viewBy === 'MULTI_BRANCH'
      ? ['Branch', 'Level', 'Year / Sem / Class', 'Subject', 'Faculty', 'Room', 'Day', 'Time']
      : ['Group', 'Branch / Level', 'Year / Sem / Class', 'Day', 'Time', 'Subject', 'Faculty', 'Room'];

  const reportRows = sortedReport.map((e) => {
    const resolved = resolveRecordBranch(
      { branch_id: e.branch_id, academic_level: e.academic_level, branchName: e.branch },
      branches
    );
    const lvl = e.academic_level ?? resolved?.academic_level ?? '—';
    const timeStr = `${e.start_time?.slice(0, 5) ?? '-'}–${e.end_time?.slice(0, 5) ?? '-'}`;
    const ysc = `${e.year ? `${e.year} / ` : ''}${formatSemesterLabel(e.semester, semesters, 'short')} / ${e.class_name}`;
    if (viewBy === 'MULTI_BRANCH') {
      return [e.branch, lvl, ysc, e.subject_name, e.faculty?.name ?? '—', e.classroom?.name ?? '—', e.day_of_week, timeStr];
    }
    const groupVal =
      viewBy === 'BRANCH'
        ? e.branch
        : viewBy === 'SEMESTER'
          ? formatSemesterLabel(e.semester, semesters, 'short')
          : viewBy === 'CLASS'
            ? e.class_name
            : viewBy === 'FACULTY'
              ? e.faculty?.name ?? '—'
              : e.subject_name;
    return [groupVal, `${e.branch} (${lvl})`, ysc, e.day_of_week, timeStr, e.subject_name, e.faculty?.name ?? '—', e.classroom?.name ?? '—'];
  });

  const exportTitle = `Timetable Report (${viewBy.replace(/_/g, '-')})`;

  return (
    <div className="space-y-6">
      {!embedded && (
        <PageHeader
          title="Timetable Views & Reports"
          subtitle="Multi-branch, branch, semester, class, faculty, and subject timetable reports."
          badge={<span className="badge-amethyst tabular-nums">{sortedReport.length} slots</span>}
          backTo={mode === 'ADMIN' ? '/admin' : '/timetable-coordinator'}
          backLabel="Back to Dashboard"
          actions={
            <PdfPrintButtons
              title={exportTitle}
              subtitle={filterSummary}
              academicLevel={effectiveLevel}
              branchId={branchIdFilter || null}
              branches={branches}
              academicYear={yearFilter || null}
              semester={semesterFilter || null}
              reportClassName={classFilter || null}
              columns={reportColumns}
              rows={reportRows}
              filename={`timetable_${viewBy.toLowerCase()}`}
              orientation="landscape"
            />
          }
        />
      )}

      {embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
            {exportTitle} ({sortedReport.length} slots)
          </div>
          <PdfPrintButtons
            title={exportTitle}
            subtitle={filterSummary}
            academicLevel={effectiveLevel}
            branchId={branchIdFilter || null}
            branches={branches}
            academicYear={yearFilter || null}
            semester={semesterFilter || null}
            reportClassName={classFilter || null}
            columns={reportColumns}
            rows={reportRows}
            filename={`timetable_${viewBy.toLowerCase()}`}
            orientation="landscape"
          />
        </div>
      )}

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error text-xs">{error}</p>}

      <div className="no-print card-fintech space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Timetable report view type">
            {(
              [
                ['MULTI_BRANCH', 'Multi-Branch Overview'],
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
                aria-selected={viewBy === k}
                onClick={() => setViewBy(k)}
                className={`min-h-[36px] rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  viewBy === k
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
            aria-label="Refresh timetable report"
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-[#475569] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <CourseTypeSelect
            id="ttr-level"
            mode="filter"
            value={courseFilter}
            onChange={(lvl) => {
              const next = (lvl || 'ALL') as 'ALL' | AcademicLevel;
              setCourseFilter(next);
              setBranchIdFilter('');
              setYearFilter((prev) => resolveYearAfterCourseChange(prev, next, 'filter'));
              setSemesterFilter((prev) => resolveSemesterAfterCourseChange(prev, next, semesters, 'filter'));
            }}
          />
          <BranchSelect
            id="ttr-branch"
            mode="filter"
            valueKey="id"
            value={branchIdFilter}
            onChange={setBranchIdFilter}
            branches={branches}
            academicLevel={courseFilter}
          />
          <AcademicYearSelect
            id="ttr-year"
            mode="filter"
            value={yearFilter}
            onChange={(ny) => {
              setYearFilter(ny);
              setSemesterFilter((prev) => resolveSemesterAfterYearChange(prev, ny, semesters, 'filter', effectiveLevel));
            }}
            semesters={semesters}
            academicLevel={effectiveLevel}
            existingValues={existingYears}
          />
          <SemesterSelect
            id="ttr-sem"
            mode="filter"
            value={semesterFilter}
            onChange={setSemesterFilter}
            semesters={semesters}
            academicYear={yearFilter}
            academicLevel={effectiveLevel}
            existingValues={existingSemesters}
          />
          <select aria-label="Filter by class" value={classFilter} onChange={(e) => setClassFilter(e.target.value)} className="w-full min-w-0 text-xs">
            <option value="">All Classes</option>
            {classOptions.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select aria-label="Filter by subject" value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)} className="w-full min-w-0 text-xs">
            <option value="">All Subjects</option>
            {subjectOptions.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select aria-label="Filter by faculty" value={facultyFilter} onChange={(e) => setFacultyFilter(e.target.value)} className="w-full min-w-0 text-xs">
            <option value="">All Faculty</option>
            {facultyOptions.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <select aria-label="Filter by day" value={dayFilter} onChange={(e) => setDayFilter(e.target.value)} className="w-full min-w-0 text-xs">
            <option value="">All Days</option>
            {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : reportRows.length === 0 ? (
        <EmptyState icon={Calendar} title="No timetable entries match" message="Adjust filters to view timetable report." compact />
      ) : (
        <div className="table-shell" role="region" aria-label={exportTitle} tabIndex={0}>
          <table className="min-w-[860px]">
            <caption className="sr-only">{exportTitle}</caption>
            <thead>
              <tr>
                {reportColumns.map((c) => <th key={c} scope="col">{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {reportRows.map((row, idx) => (
                <tr key={idx}>
                  {row.map((cell, ci) => (
                    <td key={ci} className={ci === 0 ? 'font-semibold text-[#2563EB] dark:text-[#00E5FF]' : 'text-xs'}>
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

export default TimetableReportPanel;
