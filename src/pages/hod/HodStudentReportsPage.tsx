// src/pages/hod/HodStudentReportsPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Users } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { fetchAllPages, fetchBranchesSafe, fetchCampusSettingsSafe } from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
} from '../../lib/hodHelpers';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import { generateReportFromTemplate, ReportTemplateRecord } from '../../lib/reportGenerator';
import { sanitizeErrorMessage } from '../../lib/security';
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
} from '../../lib/semesterHelpers';

const HodStudentReportsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [students, setStudents] = useState<any[]>([]);
  const [templates, setTemplates] = useState<ReportTemplateRecord[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [year, setYear] = useState('');
  const [branch, setBranch] = useState('');
  const [semester, setSemester] = useState('');
  const [className, setClassName] = useState('');
  const [period, setPeriod] = useState<'Class' | 'Semester' | 'Week' | 'Month'>('Class');
  const [attendanceThreshold, setAttendanceThreshold] = useState<number>(75);
  const [defaultersOnly, setDefaultersOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const bRes = await fetchBranchesSafe();
    const branches = bRes.data;
    const scope = await getCurrentHodScope(branches);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'Your HOD account has no valid branch assignment.');
      setStudents([]);
      setLoading(false);
      return;
    }

    const allowedIds = (scope.assignedBranches ?? []).map((b) => b.id);
    const [studRes, tplRes, semRes, settingsRes] = await Promise.all([
      fetchAllPages<any>((from, to) => {
        let q = supabase
          .from('students')
          .select('id,roll_no,name,email,year,branch,branch_id,academic_level,semester,class_name,attendance_percentage,is_defaulter');
        q = scope.isGroupHod && allowedIds.length > 0 ? q.in('branch_id', allowedIds) : q.ilike('branch', scope.branchName!);
        return q.order('roll_no').order('id').range(from, to);
      }),
      supabase
        .from('report_templates')
        .select('id,name,report_category,file_name,file_type,template_schema,branch,branch_id,academic_level')
        .in('report_category', [
          'STUDENT_REPORT',
          'STUDENT_DEFAULTER',
          'CLASS_WISE',
          'SEMESTER_WISE',
          'WEEK_WISE',
          'MONTH_WISE',
          'YEAR_WISE',
          'BRANCH_WISE',
        ]),
      fetchSemestersSafe(),
      fetchCampusSettingsSafe(),
    ]);
    setAttendanceThreshold(settingsRes.attendanceThreshold);

    if (studRes.error || tplRes.error || semRes.error) {
      setError(semRes.error || sanitizeErrorMessage(studRes.error || tplRes.error, 'Failed to load student reports.'));
    } else {
      setStudents((studRes.data ?? []).filter((s) => matchesHodRecordScope(s, scope, branches)));
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
      const list = ((tplRes.data as any[]) ?? []).filter((tpl) => {
        if (!tpl.branch && !tpl.branch_id && !tpl.academic_level) return true;
        return matchesHodRecordScope(tpl, scope, branches);
      }) as ReportTemplateRecord[];
      setTemplates(list);
      if (list.length > 0) {
        setSelectedTemplateId((prev) => prev || list[0].id);
      }
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadData();
  }, [role, loadData]);

  const existingYearValues = useMemo(() => students.map((s) => s.year), [students]);
  const branchOptions = useMemo(
    () =>
      [...new Set(students.filter((s) => matchesYearFilter(s.year, year)).map((s) => (hodScope?.isGroupHod ? s.branch_id : s.branch)).filter(Boolean))].sort(),
    [students, year, hodScope?.isGroupHod]
  );
  const existingSemesterValues = useMemo(
    () =>
      students
        .filter((s) => matchesYearFilter(s.year, year) && (!branch || (hodScope?.isGroupHod ? s.branch_id === branch : s.branch === branch)))
        .map((s) => s.semester),
    [students, year, branch, hodScope?.isGroupHod]
  );
  const classOptions = useMemo(
    () =>
      [
        ...new Set(
          students
            .filter(
              (s) =>
                matchesYearFilter(s.year, year) &&
                (!branch || (hodScope?.isGroupHod ? s.branch_id === branch : s.branch === branch)) &&
                (!semester || matchesSemesterFilter(s.semester, semester))
            )
            .map((s) => s.class_name)
            .filter(Boolean)
        ),
      ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })),
    [students, year, branch, semester, hodScope?.isGroupHod]
  );

  const filtered = useMemo(() => {
    return students
      .filter((s) => {
        if (year && !matchesYearFilter(s.year, year)) return false;
        if (branch && (hodScope?.isGroupHod ? s.branch_id !== branch : s.branch !== branch)) return false;
        if (semester && !matchesSemesterFilter(s.semester, semester)) return false;
        if (className && s.class_name !== className) return false;
        if (defaultersOnly) {
          const pctVal = Number(s.attendance_percentage);
          const isDef = Number.isFinite(pctVal) ? pctVal < attendanceThreshold : Boolean(s.is_defaulter);
          if (!isDef) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          (a.class_name ?? '').localeCompare(b.class_name ?? '', undefined, { numeric: true, sensitivity: 'base' }) ||
          String(a.roll_no ?? '').localeCompare(String(b.roll_no ?? ''), undefined, { numeric: true, sensitivity: 'base' })
      );
  }, [students, year, branch, semester, className, defaultersOnly, attendanceThreshold, hodScope?.isGroupHod]);

  const handleGenerate = () => {
    setError(null);
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    if (!tpl) {
      setError('Please upload and select a report format template in Report Format Management first.');
      return;
    }
    const payload = filtered.map((s) => ({
      roll_no: s.roll_no,
      name: s.name,
      email: s.email ?? '',
      year: s.year,
      branch: s.branch,
      semester: s.semester,
      class_name: s.class_name,
      attendance_percentage: s.attendance_percentage,
      is_defaulter: (Number.isFinite(Number(s.attendance_percentage)) ? Number(s.attendance_percentage) < attendanceThreshold : Boolean(s.is_defaulter)) ? 'Yes' : 'No',
      period,
    }));
    const activeBr = hodScope?.isGroupHod
      ? hodScope.assignedBranches?.find((b) => b.id === branch) ?? null
      : null;
    void generateReportFromTemplate(tpl, payload, {
      academicLevel: activeBr?.academic_level ?? hodScope?.academicLevel ?? 'ALL',
      department: activeBr?.branch_name ?? hodScope?.branchName ?? (branch || null),
      academicYear: year || null,
      semester: semester || null,
    }).catch((err) => setError(sanitizeErrorMessage(err, 'Failed to generate student report.')));
  };

  const hasFilters = Boolean(year || branch || semester || className || defaultersOnly);

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Student Reports"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : undefined
        }
        backTo="/hod"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            academicLevel={
              hodScope?.isGroupHod
                ? hodScope.assignedBranches?.find((b) => b.id === branch)?.academic_level ?? null
                : hodScope?.academicLevel ?? null
            }
            branchId={hodScope?.isGroupHod ? branch || null : hodScope?.branchId ?? null}
            branches={hodScope?.assignedBranches ?? []}
            department={
              hodScope?.isGroupHod
                ? hodScope.assignedBranches?.find((b) => b.id === branch)?.branch_name ?? `${hodScope.groupCode || 'DESH'} (${hodScope.assignedBranches?.length || 11} Branches · FY)`
                : hodScope?.branchName ?? (branch || null)
            }
            academicYear={year || null}
            semester={semester || null}
            reportClassName={className || null}
            periodLabel={period}
            title={defaultersOnly ? 'HOD Student Defaulter Report' : 'HOD Student Report'}
            subtitle={defaultersOnly ? `View: ${period} · Threshold: < ${attendanceThreshold}%` : `View: ${period}`}
            columns={['Roll No', 'Name', 'Year', 'Level / Branch', 'Semester', 'Class', 'Attendance %']}
            rows={filtered.map((s) => [
              s.roll_no,
              s.name,
              formatAcademicYearLabel(s.year, 'short'),
              `${s.academic_level ? `${s.academic_level} · ` : ''}${s.branch}`,
              formatSemesterLabel(s.semester, semesters, 'full'),
              s.class_name,
              `${s.attendance_percentage}%`,
            ])}
            filename={defaultersOnly ? 'hod_student_defaulter_report' : 'hod_student_report'}
          />
        }
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}

      <div className="no-print card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#64748B] dark:text-[#B8C7E8]">
            Showing <strong className="text-[#0B122C] dark:text-[#F4F7FF]">{filtered.length}</strong> of {students.length} students
          </span>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setYear('');
                setBranch('');
                setSemester('');
                setClassName('');
                setDefaultersOnly(false);
              }}
              className="btn-inline-action text-xs"
            >
              Clear Filters
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <div>
            <label htmlFor="hod-sr-year" className="form-label">Academic Year</label>
            <AcademicYearSelect
              id="hod-sr-year"
              mode="filter"
              value={year}
              onChange={(nextYear) => {
                setYear(nextYear);
                setSemester((prev) =>
                  resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', hodScope?.academicLevel)
                );
                setClassName('');
              }}
              semesters={semesters}
              academicLevel={
                (hodScope && branch ? hodScope.assignedBranches?.find((b) => b.id === branch)?.academic_level : null) ??
                hodScope?.academicLevel
              }
              firstYearOnly={Boolean(hodScope?.firstYearOnly)}
              existingValues={existingYearValues}
            />
          </div>
          <div>
            {hodScope ? (
              <LockedHodBranchField
                id="hod-sr-branch"
                scope={hodScope}
                label={hodScope.isGroupHod ? 'Branch' : 'Branch (Locked)'}
                includeAllOption={Boolean(hodScope.isGroupHod)}
                selectedBranchId={branch}
                onBranchChange={
                  hodScope.isGroupHod
                    ? (nextId) => {
                      setBranch(nextId);
                      setSemester('');
                      setClassName('');
                    }
                    : undefined
                }
              />
            ) : (
              <>
                <label htmlFor="hod-sr-branch" className="form-label">Branch</label>
                <select
                  id="hod-sr-branch"
                  value={branch}
                  onChange={(e) => {
                    setBranch(e.target.value);
                    setSemester('');
                    setClassName('');
                  }}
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
            <label htmlFor="hod-sr-sem" className="form-label">Semester</label>
            <SemesterSelect
              id="hod-sr-sem"
              mode="filter"
              value={semester}
              onChange={(v) => {
                setSemester(v);
                setClassName('');
              }}
              semesters={semesters}
              academicYear={year}
              academicLevel={
                (hodScope && branch ? hodScope.assignedBranches?.find((b) => b.id === branch)?.academic_level : null) ??
                hodScope?.academicLevel
              }
              maxSemester={hodScope?.maxSemester ?? undefined}
              existingValues={existingSemesterValues}
            />
          </div>
          <div>
            <label htmlFor="hod-sr-class" className="form-label">Class</label>
            <select
              id="hod-sr-class"
              value={className}
              onChange={(e) => setClassName(e.target.value)}
              className="w-full"
            >
              <option value="">All Classes</option>
              {classOptions.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="hod-sr-period" className="form-label">Report View</label>
            <select
              id="hod-sr-period"
              value={period}
              onChange={(e) => setPeriod(e.target.value as any)}
              className="w-full"
            >
              <option value="Class">Class-wise</option>
              <option value="Semester">Semester-wise</option>
              <option value="Week">Week-wise</option>
              <option value="Month">Month-wise</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#CBD5E1] pt-3 dark:border-[#1E3A8A]">
          <label className="flex items-center gap-2 text-sm font-medium text-[#475569] dark:text-[#B8C7E8] cursor-pointer">
            <input
              type="checkbox"
              checked={defaultersOnly}
              onChange={(e) => setDefaultersOnly(e.target.checked)}
            />
            <span>Defaulters Only (&lt; {attendanceThreshold}% attendance)</span>
          </label>
          <div className="flex flex-wrap items-end gap-2.5 w-full sm:w-auto">
            <div className="w-full min-w-0 sm:w-auto sm:max-w-xs">
              <label htmlFor="hod-sr-tpl" className="form-label">Custom Template</label>
              <select
                id="hod-sr-tpl"
                value={selectedTemplateId}
                onChange={(e) => setSelectedTemplateId(e.target.value)}
                className="w-full"
              >
                <option value="">Select Uploaded Report Format</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>{`${t.name} (${t.report_category} - .${t.file_type})`}</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!selectedTemplateId || filtered.length === 0}
              onClick={handleGenerate}
              className="btn-fintech disabled:opacity-50"
            >
              Generate &amp; Download Report
            </button>
            <Link to="/hod/report-formats" className="btn-fintech-secondary text-xs sm:text-sm">
              Manage Report Formats
            </Link>
          </div>
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No students match filters"
          message="Adjust your academic year, branch, semester, class, or defaulter filter above."
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Student attendance report" className="table-shell">
          <table className="min-w-[720px]">
            <caption className="sr-only">Student attendance summary report</caption>
            <thead>
              <tr>
                <th scope="col">Roll No</th>
                <th scope="col">Name</th>
                <th scope="col">Year</th>
                <th scope="col">Branch</th>
                <th scope="col">Semester</th>
                <th scope="col">Class</th>
                <th scope="col">Attendance %</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((s) => {
                const pct = Number(s.attendance_percentage ?? 0);
                return (
                  <tr key={s.id}>
                    <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF] tabular-nums">{s.roll_no}</td>
                    <td className="font-semibold">{s.name}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{s.year}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{s.branch}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{formatSemesterLabel(s.semester, semesters, 'full')}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{s.class_name}</td>
                    <td>
                      <span className={pct >= attendanceThreshold ? 'badge-green tabular-nums' : 'badge-rose tabular-nums'}>
                        {s.attendance_percentage}%
                      </span>
                    </td>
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

export default HodStudentReportsPage;
