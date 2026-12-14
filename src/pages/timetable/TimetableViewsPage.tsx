// src/pages/timetable/TimetableViewsPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { sanitizeErrorMessage } from '../../lib/security';
import { AcademicLevel, BranchRow, fetchAllPages, fetchBranchesSafe, resolveRecordBranch } from '../../lib/adminHelpers';
import { BranchSelect, CourseTypeSelect } from '../../components/common/BranchSubjectSelect';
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
  resolveSemesterAfterCourseChange,
  resolveSemesterAfterYearChange,
  resolveYearAfterCourseChange,
  SemesterRow,
} from '../../lib/semesterHelpers';

type ViewBy = 'CLASS' | 'BRANCH' | 'YEAR' | 'SEMESTER';

const TimetableViewsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [entries, setEntries] = useState<any[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [viewBy, setViewBy] = useState<ViewBy>('CLASS');
  const [yearFilter, setYearFilter] = useState('');
  const [selectedValue, setSelectedValue] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [courseFilter, setCourseFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [selectedBranchId, setSelectedBranchId] = useState('');

  const effectiveLevel = useMemo<'ALL' | AcademicLevel>(() => {
    if (selectedBranchId) {
      const matched = branches.find((b) => b.id === selectedBranchId);
      if (matched) return matched.academic_level;
    }
    return courseFilter;
  }, [branches, selectedBranchId, courseFilter]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, ttRes, semRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchAllPages<any>((from, to) =>
        supabase
          .from('timetables')
          .select('id,day_of_week,start_time,end_time,subject_name,year,branch,branch_id,academic_level,semester,class_name,adjusted_at,faculty:faculty_id(name),original_faculty:original_faculty_id(name)')
          .order('day_of_week')
          .order('start_time')
          .order('id')
          .range(from, to)
      ),
      fetchSemestersSafe(),
    ]);

    if (bRes.error || ttRes.error || semRes.error) {
      setError(bRes.error || semRes.error || sanitizeErrorMessage(ttRes.error, 'Failed to load timetable schedules.'));
    } else {
      setBranches(bRes.data);
      setEntries(ttRes.data ?? []);
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'TIME_TABLE_COORDINATOR') loadData();
  }, [role, loadData]);

  const filterOptions = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      const matchedBranch = resolveRecordBranch(
        { branch_id: e.branch_id, academic_level: e.academic_level, branchName: e.branch },
        branches
      );
      if (courseFilter !== 'ALL') {
        const lvl = e.academic_level ?? matchedBranch?.academic_level ?? null;
        if (lvl !== courseFilter) return;
      }
      if (selectedBranchId && matchedBranch?.id !== selectedBranchId) return;
      if (viewBy === 'CLASS') set.add(e.class_name);
      else if (viewBy === 'BRANCH') set.add(e.branch);
      else if (viewBy === 'YEAR') set.add(e.year);
      else set.add(e.semester);
    });
    return Array.from(set).filter(Boolean).sort();
  }, [entries, branches, courseFilter, selectedBranchId, viewBy]);

  const existingYears = useMemo(() => entries.map((e) => e.year), [entries]);
  const existingSemestersForYear = useMemo(
    () => entries.filter((e) => matchesYearFilter(e.year, yearFilter)).map((e) => e.semester),
    [entries, yearFilter]
  );

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      const matchedBranch = resolveRecordBranch(
        { branch_id: e.branch_id, academic_level: e.academic_level, branchName: e.branch },
        branches
      );
      if (courseFilter !== 'ALL') {
        const lvl = e.academic_level ?? matchedBranch?.academic_level ?? null;
        if (lvl !== courseFilter) return false;
      }
      if (selectedBranchId) {
        if (matchedBranch?.id !== selectedBranchId) return false;
      }
      if (viewBy === 'SEMESTER' && yearFilter && !matchesYearFilter(e.year, yearFilter)) return false;
      if (!selectedValue) return true;
      if (viewBy === 'CLASS') return e.class_name === selectedValue;
      if (viewBy === 'BRANCH') return e.branch === selectedValue;
      if (viewBy === 'YEAR') return matchesYearFilter(e.year, selectedValue);
      return matchesSemesterFilter(e.semester, selectedValue);
    });
  }, [entries, branches, courseFilter, selectedBranchId, viewBy, yearFilter, selectedValue]);

  if (role !== 'TIME_TABLE_COORDINATOR') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Timetable Views"
        subtitle="Filter timetable schedules by class, branch, academic year, or semester."
        badge={<span className="badge-amethyst tabular-nums">{filtered.length} slots</span>}
        backTo="/timetable-coordinator"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title={`Timetable (${viewBy}-wise)`}
            academicLevel={effectiveLevel}
            department={
              branches.find((b) => b.id === selectedBranchId)?.branch_name ??
              (viewBy === 'BRANCH' && selectedValue ? selectedValue : null)
            }
            branchId={selectedBranchId || null}
            branches={branches}
            academicYear={yearFilter || (viewBy === 'YEAR' && selectedValue ? selectedValue : null)}
            semester={viewBy === 'SEMESTER' && selectedValue ? selectedValue : null}
            reportClassName={viewBy === 'CLASS' && selectedValue ? selectedValue : null}
            subtitle={selectedValue || (yearFilter ? formatAcademicYearLabel(yearFilter) : 'All')}
            columns={['Year / Branch / Sem / Class', 'Day', 'Start Time', 'End Time', 'Subject', 'Assigned Faculty']}
            rows={filtered.map((e) => [
              `${e.year ? `${e.year} / ` : ''}${e.branch} / ${formatSemesterLabel(e.semester, semesters, 'short')} / ${e.class_name}`,
              e.day_of_week,
              e.start_time?.slice(0, 5) ?? '-',
              e.end_time?.slice(0, 5) ?? '-',
              e.subject_name,
              `${e.faculty?.name ?? '-'}${e.adjusted_at && e.original_faculty?.name ? ` (Adjusted from ${e.original_faculty.name})` : ''}`,
            ])}
            filename={`timetable_${viewBy.toLowerCase()}`}
          />
        }
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}

      <div className={`no-print grid grid-cols-1 gap-3 sm:grid-cols-2 ${viewBy === 'SEMESTER' ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} card-fintech`}>
        <div>
          <label htmlFor="tt-view-by" className="form-label">Group By</label>
          <select
            id="tt-view-by"
            value={viewBy}
            onChange={(e) => {
              setViewBy(e.target.value as ViewBy);
              setYearFilter('');
              setSelectedValue('');
            }}
            className="w-full"
          >
            <option value="CLASS">Class-wise View</option>
            <option value="BRANCH">Branch-wise View</option>
            <option value="YEAR">Academic Year-wise View</option>
            <option value="SEMESTER">Semester-wise View</option>
          </select>
        </div>

        <div>
          <label htmlFor="tt-view-course" className="form-label">Course Type</label>
          <CourseTypeSelect
            id="tt-view-course"
            mode="filter"
            value={courseFilter}
            onChange={(lvl) => {
              const nextLevel = (lvl || 'ALL') as 'ALL' | AcademicLevel;
              setCourseFilter(nextLevel);
              setSelectedBranchId('');
              setYearFilter((prev) => resolveYearAfterCourseChange(prev, nextLevel, 'filter'));
              if (viewBy === 'SEMESTER') {
                setSelectedValue((prev) => resolveSemesterAfterCourseChange(prev, nextLevel, semesters, 'filter'));
              } else if (viewBy === 'YEAR') {
                setSelectedValue((prev) => resolveYearAfterCourseChange(prev, nextLevel, 'filter'));
              }
            }}
          />
        </div>

        {viewBy === 'SEMESTER' && (
          <div>
            <label htmlFor="tt-view-year" className="form-label">Academic Year</label>
            <AcademicYearSelect
              id="tt-view-year"
              mode="filter"
              value={yearFilter}
              onChange={(nextYear) => {
                setYearFilter(nextYear);
                setSelectedValue((prev) =>
                  resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', effectiveLevel)
                );
              }}
              semesters={semesters}
              academicLevel={effectiveLevel}
              existingValues={existingYears}
            />
          </div>
        )}

        <div>
          <label htmlFor="tt-view-val" className="form-label">
            {viewBy === 'SEMESTER' ? 'Semester' : viewBy === 'YEAR' ? 'Academic Year' : viewBy === 'BRANCH' ? 'Branch' : 'Filter Value'}
          </label>
          {viewBy === 'BRANCH' ? (
            <BranchSelect
              id="tt-view-val"
              mode="filter"
              valueKey="id"
              value={selectedBranchId}
              onChange={(bId) => setSelectedBranchId(bId)}
              branches={branches}
              academicLevel={courseFilter}
            />
          ) : viewBy === 'SEMESTER' ? (
            <SemesterSelect
              id="tt-view-val"
              mode="filter"
              value={selectedValue}
              onChange={setSelectedValue}
              semesters={semesters}
              academicYear={yearFilter}
              academicLevel={effectiveLevel}
              existingValues={existingSemestersForYear}
              placeholder="All Semesters"
            />
          ) : viewBy === 'YEAR' ? (
            <AcademicYearSelect
              id="tt-view-val"
              mode="filter"
              value={selectedValue}
              onChange={setSelectedValue}
              semesters={semesters}
              academicLevel={effectiveLevel}
              existingValues={existingYears}
              placeholder="All Academic Years"
            />
          ) : (
            <select
              id="tt-view-val"
              value={selectedValue}
              onChange={(e) => setSelectedValue(e.target.value)}
              className="w-full"
            >
              <option value="">All</option>
              {filterOptions.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          )}
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={SlidersHorizontal}
          title="No timetable records found"
          message="Adjust your filter or schedule timetable slots first."
        />
      ) : (
        <div className="table-shell" role="region" aria-label="Filtered timetable schedules" tabIndex={0}>
          <table className="min-w-[680px]">
            <caption className="sr-only">Filtered timetable schedules</caption>
            <thead>
              <tr>
                <th scope="col">Year / Branch / Sem / Class</th>
                <th scope="col">Day</th>
                <th scope="col">Start Time</th>
                <th scope="col">End Time</th>
                <th scope="col">Subject</th>
                <th scope="col">Assigned Faculty</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((e) => (
                <tr key={e.id}>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{`${e.year ? `${e.year} / ` : ''}${e.branch} / ${formatSemesterLabel(e.semester, semesters, 'short')} / ${e.class_name}`}</td>
                  <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{e.day_of_week}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{e.start_time?.slice(0, 5) ?? '-'}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{e.end_time?.slice(0, 5) ?? '-'}</td>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{e.subject_name}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">
                    {e.faculty?.name ?? '-'}
                    {e.adjusted_at && e.original_faculty?.name && (
                      <span className="ml-2 badge-green">
                        {`Adjusted from ${e.original_faculty.name}`}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default TimetableViewsPage;
