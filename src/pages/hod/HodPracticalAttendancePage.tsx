// src/pages/hod/HodPracticalAttendancePage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage } from '../../lib/security';
import { fetchAllPages, fetchBranchesSafe, fetchKeysetPage, KeysetCursor } from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
} from '../../lib/hodHelpers';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  resolveSemesterAfterYearChange,
  SemesterRow,
} from '../../lib/semesterHelpers';

interface PracticalAttendanceRow {
  id: string;
  status: 'PRESENT' | 'ABSENT';
  recorded_at: string;
  practical?: {
    title: string;
    subject_name: string;
    year: string;
    branch: string;
    branch_id?: string | null;
    academic_level?: string | null;
    semester: string;
    class_name: string;
    practical_date: string;
    practical_time: string;
  } | null;
  student?: {
    roll_no: string;
    name: string;
  } | null;
}

const HodPracticalAttendancePage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [rows, setRows] = useState<PracticalAttendanceRow[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<KeysetCursor | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [keysetActive, setKeysetActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [yearFilter, setYearFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');

  const loadAttendance = useCallback(async () => {
    setLoading(true);
    setError(null);
    const bRes = await fetchBranchesSafe();
    const branches = bRes.data;
    const scope = await getCurrentHodScope(branches);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'Your HOD account has no valid branch assignment.');
      setRows([]);
      setNextCursor(null);
      setHasMore(false);
      setLoading(false);
      return;
    }

    const [ksRes, semRes] = await Promise.all([
      scope.isGroupHod
        ? Promise.resolve({ items: [] as PracticalAttendanceRow[], nextCursor: null, hasMore: false, error: null, rpcMissing: true })
        : fetchKeysetPage<PracticalAttendanceRow>({
            kind: 'practical_attendance',
            limit: 100,
            branchId: scope.branchId ?? null,
            academicLevel: scope.academicLevel ?? null,
          }),
      fetchSemestersSafe(),
    ]);

    if (!ksRes.error && !ksRes.rpcMissing) {
      if (semRes.error) {
        setError(semRes.error);
      } else {
        setRows(
          ksRes.items.filter((r) => r.practical && matchesHodRecordScope(r.practical, scope, branches))
        );
        setNextCursor(ksRes.nextCursor);
        setHasMore(ksRes.hasMore);
        setKeysetActive(true);
        setSemesters(semRes.data);
        setSemMigrationPending(semRes.migrationPending);
      }
      setLoading(false);
      return;
    }

    const attRes = await fetchAllPages<PracticalAttendanceRow>((from, to) =>
      supabase
        .from('practical_attendance')
        .select(
          'id,status,recorded_at,practical:practical_id(title,subject_name,year,branch,branch_id,academic_level,semester,class_name,practical_date,practical_time),student:student_id(roll_no,name)'
        )
        .order('recorded_at', { ascending: false })
        .order('id')
        .range(from, to)
    );

    if (attRes.error || semRes.error) {
      setError(semRes.error || sanitizeErrorMessage(attRes.error, 'Failed to load practical attendance.'));
    } else {
      setRows(
        (attRes.data ?? []).filter((r) => r.practical && matchesHodRecordScope(r.practical, scope, branches))
      );
      setNextCursor(null);
      setHasMore(false);
      setKeysetActive(false);
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
    }
    setLoading(false);
  }, []);

  const loadMoreAttendance = useCallback(async () => {
    if (!hodScope || loadingMore || !nextCursor || !keysetActive) return;
    setLoadingMore(true);
    const bRes = await fetchBranchesSafe();
    const ksRes = await fetchKeysetPage<PracticalAttendanceRow>({
      kind: 'practical_attendance',
      limit: 100,
      cursor: nextCursor,
      branchId: hodScope.branchId ?? null,
      academicLevel: hodScope.academicLevel ?? null,
    });
    if (ksRes.error) {
      setError(sanitizeErrorMessage(ksRes.error, 'Failed to load more practical attendance rows.'));
    } else {
      const scoped = ksRes.items.filter(
        (r) => r.practical && matchesHodRecordScope(r.practical, hodScope, bRes.data)
      );
      setRows((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...scoped.filter((x) => !seen.has(x.id))];
      });
      setNextCursor(ksRes.nextCursor);
      setHasMore(ksRes.hasMore);
    }
    setLoadingMore(false);
  }, [hodScope, loadingMore, nextCursor, keysetActive]);

  const loadAllForExport = useCallback(async () => {
    if (!hodScope || loadingMore) return;
    setLoadingMore(true);
    const bRes = await fetchBranchesSafe();
    const attRes = await fetchAllPages<PracticalAttendanceRow>((from, to) =>
      supabase
        .from('practical_attendance')
        .select(
          'id,status,recorded_at,practical:practical_id(title,subject_name,year,branch,branch_id,academic_level,semester,class_name,practical_date,practical_time),student:student_id(roll_no,name)'
        )
        .order('recorded_at', { ascending: false })
        .order('id')
        .range(from, to)
    );
    if (attRes.error) {
      setError(sanitizeErrorMessage(attRes.error, 'Failed to load full practical attendance list.'));
    } else {
      setRows(
        (attRes.data ?? []).filter((r) => r.practical && matchesHodRecordScope(r.practical, hodScope, bRes.data))
      );
      setHasMore(false);
      setNextCursor(null);
    }
    setLoadingMore(false);
  }, [hodScope, loadingMore]);

  useEffect(() => {
    if (role === 'HOD') loadAttendance();
  }, [role, loadAttendance]);

  const existingYearValues = useMemo(
    () => rows.map((r) => r.practical?.year),
    [rows]
  );
  const branchOptions = useMemo(
    () =>
      [
        ...new Set(
          rows
            .filter((r) => matchesYearFilter(r.practical?.year, yearFilter))
            .map((r) => r.practical?.branch)
            .filter(Boolean) as string[]
        ),
      ].sort(),
    [rows, yearFilter]
  );
  const existingSemesterValues = useMemo(
    () =>
      rows
        .filter(
          (r) =>
            matchesYearFilter(r.practical?.year, yearFilter) &&
            (!branchFilter || (hodScope?.isGroupHod ? r.practical?.branch_id === branchFilter : r.practical?.branch === branchFilter))
        )
        .map((r) => r.practical?.semester),
    [rows, yearFilter, branchFilter, hodScope?.isGroupHod]
  );
  const classOptions = useMemo(
    () =>
      [
        ...new Set(
          rows
            .filter(
              (r) =>
                matchesYearFilter(r.practical?.year, yearFilter) &&
                (!branchFilter || (hodScope?.isGroupHod ? r.practical?.branch_id === branchFilter : r.practical?.branch === branchFilter)) &&
                (!semesterFilter || matchesSemesterFilter(r.practical?.semester, semesterFilter))
            )
            .map((r) => r.practical?.class_name)
            .filter(Boolean) as string[]
        ),
      ].sort(),
    [rows, yearFilter, branchFilter, semesterFilter, hodScope?.isGroupHod]
  );

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (yearFilter && !matchesYearFilter(r.practical?.year, yearFilter)) return false;
      if (branchFilter && (hodScope?.isGroupHod ? r.practical?.branch_id !== branchFilter : r.practical?.branch !== branchFilter)) return false;
      if (semesterFilter && !matchesSemesterFilter(r.practical?.semester, semesterFilter)) return false;
      if (classFilter && r.practical?.class_name !== classFilter) return false;
      if (dateFilter && r.practical?.practical_date !== dateFilter) return false;
      return true;
    });
  }, [rows, yearFilter, branchFilter, semesterFilter, classFilter, dateFilter, hodScope?.isGroupHod]);

  const presentCount = useMemo(() => filtered.filter((r) => r.status === 'PRESENT').length, [filtered]);
  const absentCount = filtered.length - presentCount;
  const hasFilters = Boolean(yearFilter || branchFilter || semesterFilter || classFilter || dateFilter);

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Practical Attendance"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : undefined
        }
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="badge-green tabular-nums">{presentCount} present</span>
            <span className="badge-rose tabular-nums">{absentCount} absent</span>
          </div>
        }
        backTo="/hod"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title="HOD Practical Attendance Report"
            academicLevel={
              hodScope?.isGroupHod
                ? hodScope.assignedBranches?.find((b) => b.id === branchFilter)?.academic_level ?? null
                : hodScope?.academicLevel ?? null
            }
            branchId={hodScope?.isGroupHod ? branchFilter || null : hodScope?.branchId ?? null}
            branches={hodScope?.assignedBranches ?? []}
            department={
              hodScope?.isGroupHod
                ? hodScope.assignedBranches?.find((b) => b.id === branchFilter)?.branch_name ??
                  `${hodScope.groupCode || 'DESH'} (${hodScope.assignedBranches?.length ?? 0} Branches${hodScope.firstYearOnly ? ' · FY' : ''})`
                : hodScope?.branchName ?? branchFilter ?? null
            }
            academicYear={yearFilter || null}
            semester={semesterFilter || null}
            reportClassName={classFilter || null}
            periodLabel={dateFilter || undefined}
            columns={['Practical', 'Subject', 'Class', 'Date', 'Roll No', 'Student', 'Status']}
            rows={filtered.map((r) => [
              r.practical?.title ?? '-',
              r.practical?.subject_name ?? '-',
              r.practical ? `${r.practical.branch} ${r.practical.class_name}` : '-',
              r.practical?.practical_date ?? '-',
              r.student?.roll_no ?? '-',
              r.student?.name ?? '-',
              r.status,
            ])}
            filename="hod_practical_attendance"
          />
        }
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}

      <div className="no-print card-fintech space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#64748B] dark:text-[#B8C7E8]">
            Showing <strong className="text-[#0B122C] dark:text-[#F4F7FF]">{filtered.length}</strong> of {rows.length} entries
          </span>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setYearFilter('');
                setBranchFilter('');
                setSemesterFilter('');
                setClassFilter('');
                setDateFilter('');
              }}
              className="btn-inline-action text-xs"
            >
              Clear Filters
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <div>
            <label htmlFor="hod-pa-year" className="form-label">Academic Year</label>
            <AcademicYearSelect
              id="hod-pa-year"
              mode="filter"
              value={yearFilter}
              onChange={(nextYear) => {
                setYearFilter(nextYear);
                setSemesterFilter((prev) =>
                  resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', hodScope?.academicLevel)
                );
                setClassFilter('');
              }}
              semesters={semesters}
              academicLevel={
                (hodScope && branchFilter ? hodScope.assignedBranches?.find((b) => b.id === branchFilter)?.academic_level : null) ??
                hodScope?.academicLevel
              }
              firstYearOnly={Boolean(hodScope?.firstYearOnly)}
              existingValues={existingYearValues}
            />
          </div>
          <div>
            {hodScope ? (
              <LockedHodBranchField
                id="hod-pa-branch"
                scope={hodScope}
                label={hodScope.isGroupHod ? 'Branch' : 'Branch (Locked)'}
                includeAllOption={Boolean(hodScope.isGroupHod)}
                selectedBranchId={branchFilter}
                onBranchChange={
                  hodScope.isGroupHod
                    ? (nextId) => {
                        setBranchFilter(nextId);
                        setClassFilter('');
                      }
                    : undefined
                }
              />
            ) : (
              <>
                <label htmlFor="hod-pa-branch" className="form-label">Branch</label>
                <select
                  id="hod-pa-branch"
                  value={branchFilter}
                  onChange={(e) => {
                    setBranchFilter(e.target.value);
                    setClassFilter('');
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
            <label htmlFor="hod-pa-sem" className="form-label">Semester</label>
            <SemesterSelect
              id="hod-pa-sem"
              mode="filter"
              value={semesterFilter}
              onChange={(v) => {
                setSemesterFilter(v);
                setClassFilter('');
              }}
              semesters={semesters}
              academicYear={yearFilter}
              academicLevel={
                (hodScope && branchFilter ? hodScope.assignedBranches?.find((b) => b.id === branchFilter)?.academic_level : null) ??
                hodScope?.academicLevel
              }
              maxSemester={hodScope?.maxSemester ?? undefined}
              existingValues={existingSemesterValues}
            />
          </div>
          <div>
            <label htmlFor="hod-pa-class" className="form-label">Class</label>
            <select
              id="hod-pa-class"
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
            <label htmlFor="hod-pa-date" className="form-label">Practical Date</label>
            <input
              id="hod-pa-date"
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="w-full"
            />
          </div>
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={FlaskConical}
          title="No practical attendance records"
          message={
            hasFilters
              ? 'No practical attendance records match the selected filters.'
              : 'Practical attendance records will appear here once faculty log practical sessions.'
          }
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Practical attendance list" className="table-shell">
          <table className="min-w-[740px]">
            <caption className="sr-only">Student practical attendance records</caption>
            <thead>
              <tr>
                <th scope="col">Practical</th>
                <th scope="col">Subject</th>
                <th scope="col">Branch / Class</th>
                <th scope="col">Date</th>
                <th scope="col">Roll No</th>
                <th scope="col">Student</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.id}>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{r.practical?.title ?? '-'}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{r.practical?.subject_name ?? '-'}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">
                    {r.practical
                      ? `${r.practical.branch} / ${formatSemesterLabel(r.practical.semester, semesters, 'short')} / ${r.practical.class_name}`
                      : '-'}
                  </td>
                  <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{r.practical?.practical_date ?? '-'}</td>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF] tabular-nums">{r.student?.roll_no ?? '-'}</td>
                  <td className="font-medium">{r.student?.name ?? '-'}</td>
                  <td>
                    <span className={r.status === 'PRESENT' ? 'badge-green' : 'badge-rose'}>
                      {r.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {hasMore && (
            <div className="no-print flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] px-4 py-3 text-xs dark:border-[#3B82F6]/20">
              <span className="text-[#475569] dark:text-[#B8C7E8]">
                Showing first {rows.length} recent records for fast load.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={loadMoreAttendance}
                  className="btn-fintech-secondary text-xs"
                >
                  {loadingMore ? 'Loading...' : 'Load Next 100'}
                </button>
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={loadAllForExport}
                  className="btn-fintech text-xs"
                >
                  Load All for Report
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default HodPracticalAttendancePage;
