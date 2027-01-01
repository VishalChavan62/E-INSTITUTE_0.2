// src/pages/admin/AdminStudentsPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Eye, KeyRound, Layers, Mail, RefreshCw, RotateCcw, Search, Users } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import PageHeader from '../../components/ui/PageHeader';
import ModalDialog from '../../components/ui/ModalDialog';
import { StatCard } from '../../components/ui/DashboardCard';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import { BranchSelect, CourseTypeSelect } from '../../components/common/BranchSubjectSelect';
import StudentExcelImportPanel from '../../components/common/StudentExcelImportPanel';
import StudentCredentialModal, { CredentialTargetStudent } from '../../components/common/StudentCredentialModal';
import { fetchStudentCredentialStatuses, StudentCredentialStatus } from '../../lib/studentProvisioning';
import { sanitizeErrorMessage, validateEmail } from '../../lib/security';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  getAcademicYearSortKey,
  getSemesterSortKey,
  matchesSemesterFilter,
  matchesYearFilter,
  resolveSemesterAfterCourseChange,
  resolveSemesterAfterYearChange,
  resolveYearAfterCourseChange,
  SemesterRow,
} from '../../lib/semesterHelpers';
import {
  AcademicLevel,
  AdminStudentRow,
  BranchRow,
  fetchBranchesSafe,
  fetchStudentsSafe,
  inferAcademicLevel,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';

interface BreakdownEntry {
  label: string;
  count: number;
}

function summarizeGroup(items: AdminStudentRow[], getKey: (s: AdminStudentRow) => string): BreakdownEntry[] {
  const map = new Map<string, number>();
  items.forEach((s) => {
    const k = getKey(s).trim() || 'Unspecified';
    map.set(k, (map.get(k) ?? 0) + 1);
  });
  return Array.from(map.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

const AdminStudentsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const { confirm } = useFeedback();
  const emailLockRef = useRef(false);
  const [searchParams] = useSearchParams();

  const initialLevel = searchParams.get('level');
  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel>(
    initialLevel === 'DIPLOMA' || initialLevel === 'DEGREE' ? initialLevel : 'ALL'
  );

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [students, setStudents] = useState<AdminStudentRow[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearch = useDebouncedValue(searchTerm, 180);
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [credentialStatuses, setCredentialStatuses] = useState<Map<string, StudentCredentialStatus>>(new Map());
  const [credTarget, setCredTarget] = useState<CredentialTargetStudent | null>(null);
  const [editEmailTarget, setEditEmailTarget] = useState<AdminStudentRow | null>(null);
  const [editEmailValue, setEditEmailValue] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);
  const [editEmailError, setEditEmailError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, sRes, semRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchStudentsSafe(),
      fetchSemestersSafe(),
    ]);
    const firstErr = bRes.error || sRes.error || semRes.error;
    if (firstErr) setError(firstErr);
    setBranches(bRes.data);
    setStudents(sRes.data);
    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);
    if (sRes.data.length > 0) {
      const statusMap = await fetchStudentCredentialStatuses(sRes.data.map((s) => s.id));
      setCredentialStatuses(statusMap);
    } else {
      setCredentialStatuses(new Map());
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ADMIN') loadData();
  }, [role, loadData]);

  const effectiveLevel = useMemo<'ALL' | AcademicLevel>(() => {
    if (selectedBranchId && selectedBranchId !== 'UNASSIGNED') {
      const matched = branches.find((b) => b.id === selectedBranchId);
      if (matched) return matched.academic_level;
    }
    return levelFilter;
  }, [branches, selectedBranchId, levelFilter]);

  const handleSelectBranch = (branchId: string | null) => {
    setSelectedBranchId(branchId);
    setYearFilter('');
    setSemesterFilter('');
    setClassFilter('');
  };

  const {
    diplomaCount,
    degreeCount,
    unassignedCount,
    branchStats,
    studentBranchMap,
    unassignedStudents,
  } = useMemo(() => {
    let diploma = 0;
    let degree = 0;
    let unassigned = 0;
    const stuMap = new Map<string, BranchRow | null>();
    const groupByBranch = new Map<string, AdminStudentRow[]>();

    students.forEach((s) => {
      const matched = resolveRecordBranch(
        { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
        branches
      );
      stuMap.set(s.id, matched);

      const lvl = inferAcademicLevel(
        { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
        branches
      );
      if (lvl === 'DIPLOMA') diploma += 1;
      else if (lvl === 'DEGREE') degree += 1;
      else unassigned += 1;

      if (matched) {
        const list = groupByBranch.get(matched.id) ?? [];
        list.push(s);
        groupByBranch.set(matched.id, list);
      }
    });

    const stats = branches
      .filter((b) => levelFilter === 'ALL' || b.academic_level === levelFilter)
      .map((branch) => {
        const rows = groupByBranch.get(branch.id) ?? [];
        const active = rows.filter((s) => (s.status ?? 'ACTIVE') === 'ACTIVE').length;
        const inactive = rows.length - active;
        return {
          branch,
          total: rows.length,
          active,
          inactive,
          classWise: summarizeGroup(rows, (s) => s.class_name),
          yearWise: summarizeGroup(rows, (s) => formatAcademicYearLabel(s.year, 'short')).sort(
            (a, b) => getAcademicYearSortKey(a.label) - getAcademicYearSortKey(b.label) || a.label.localeCompare(b.label)
          ),
          semWise: summarizeGroup(rows, (s) => formatSemesterLabel(s.semester, semesters, 'short')).sort(
            (a, b) => getSemesterSortKey(a.label) - getSemesterSortKey(b.label) || a.label.localeCompare(b.label)
          ),
        };
      });

    return {
      diplomaCount: diploma,
      degreeCount: degree,
      unassignedCount: unassigned,
      branchStats: stats,
      studentBranchMap: stuMap,
      unassignedStudents: students.filter((s) => stuMap.get(s.id) === null),
    };
  }, [students, branches, levelFilter, semesters]);

  const rosterBase = useMemo(() => {
    if (selectedBranchId === 'UNASSIGNED') return unassignedStudents;
    if (selectedBranchId) {
      return students.filter((s) => studentBranchMap.get(s.id)?.id === selectedBranchId);
    }
    if (levelFilter !== 'ALL') {
      return students.filter(
        (s) =>
          inferAcademicLevel(
            { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
            branches
          ) === levelFilter
      );
    }
    return students;
  }, [selectedBranchId, unassignedStudents, students, studentBranchMap, levelFilter, branches]);

  const existingYears = useMemo(() => rosterBase.map((s) => s.year), [rosterBase]);
  const existingSemesterValues = useMemo(
    () => rosterBase.filter((s) => matchesYearFilter(s.year, yearFilter)).map((s) => s.semester),
    [rosterBase, yearFilter]
  );
  const classOpts = useMemo(
    () =>
      [
        ...new Set(
          rosterBase
            .filter(
              (s) =>
                matchesYearFilter(s.year, yearFilter) &&
                matchesSemesterFilter(s.semester, semesterFilter)
            )
            .map((s) => s.class_name)
            .filter(Boolean)
        ),
      ].sort(),
    [rosterBase, yearFilter, semesterFilter]
  );

  const filteredRoster = useMemo(() => {
    return rosterBase
      .filter((s) => {
        if (yearFilter && !matchesYearFilter(s.year, yearFilter)) return false;
        if (semesterFilter && !matchesSemesterFilter(s.semester, semesterFilter)) return false;
        if (classFilter && normKey(s.class_name) !== normKey(classFilter)) return false;
        if (debouncedSearch.trim()) {
          const q = debouncedSearch.trim().toLowerCase();
          if (
            !s.name.toLowerCase().includes(q) &&
            !s.roll_no.toLowerCase().includes(q) &&
            !(s.email ?? '').toLowerCase().includes(q) &&
            !(s.branch ?? '').toLowerCase().includes(q)
          ) {
            return false;
          }
        }
        return true;
      })
      .sort(
        (a, b) =>
          (a.class_name ?? '').localeCompare(b.class_name ?? '') ||
          a.roll_no.localeCompare(b.roll_no, undefined, { numeric: true, sensitivity: 'base' })
      );
  }, [rosterBase, yearFilter, semesterFilter, classFilter, debouncedSearch]);

  const openEmailEditor = (stu: AdminStudentRow) => {
    setEditEmailTarget(stu);
    setEditEmailValue(stu.email ?? '');
    setEditEmailError(null);
    setActionSuccess(null);
  };

  const handleSaveStudentEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editEmailTarget || emailLockRef.current || savingEmail) return;
    setEditEmailError(null);
    let cleanEmail: string | null = null;
    if (editEmailValue.trim()) {
      const check = validateEmail(editEmailValue);
      if (!check.valid) {
        setEditEmailError(check.error || 'Please enter a valid email address.');
        return;
      }
      cleanEmail = check.value;
    }

    const credStat = credentialStatuses.get(editEmailTarget.id);
    if (!cleanEmail && editEmailTarget.email && (credStat?.credential_issued_at || credStat?.user_id)) {
      const ok = await confirm({
        title: 'Clear Student Email',
        message: `Clear email address for "${editEmailTarget.name}" (Roll ${editEmailTarget.roll_no})? Account recovery may be affected.`,
        confirmLabel: 'Clear Email',
        variant: 'warning',
      });
      if (!ok) return;
    }

    emailLockRef.current = true;
    setSavingEmail(true);
    try {
      const { error: updErr } = await supabase
        .from('students')
        .update({ email: cleanEmail })
        .eq('id', editEmailTarget.id);

      if (updErr) {
        setEditEmailError(sanitizeErrorMessage(updErr, 'Failed to update student email.'));
        return;
      }

      setActionSuccess(`Updated email for ${editEmailTarget.name} (Roll ${editEmailTarget.roll_no}).`);
      setEditEmailTarget(null);
      await loadData();
    } finally {
      emailLockRef.current = false;
      setSavingEmail(false);
    }
  };

  const selectedBranchLabel = useMemo(() => {
    if (selectedBranchId === 'UNASSIGNED') return 'Unassigned Academic Level Students';
    if (selectedBranchId) {
      const b = branches.find((br) => br.id === selectedBranchId);
      if (b) return `${b.academic_level} · ${b.branch_name} (${b.branch_code}) Student Roster`;
    }
    return levelFilter === 'ALL' ? 'Institute Student Directory' : `${levelFilter} Wing Student Directory`;
  }, [selectedBranchId, branches, levelFilter]);

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const hasRosterFilters = Boolean(searchTerm || yearFilter || semesterFilter || classFilter || selectedBranchId || levelFilter !== 'ALL');

  return (
    <div className="space-y-6">
      <PageHeader
        title="Student Directory"
        backTo="/admin"
        actions={
          <button type="button" onClick={loadData} className="btn-fintech-secondary text-xs sm:text-sm">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        }
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <div role="alert" className="alert-error">{error}</div>}
      {actionSuccess && <div role="status" className="alert-success">{actionSuccess}</div>}

      {/* Institute Student Overview */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Diploma Students" value={diplomaCount} icon={Layers} />
        <StatCard label="Total Degree Students" value={degreeCount} accent="emerald" icon={Layers} />
        <StatCard label="Total Institute Students" value={students.length} icon={Users} />
        <StatCard label="Unassigned Level" value={unassignedCount} accent="amber" icon={AlertTriangle} />
      </div>

      {/* Multi-Sheet Excel Import across Diploma & Degree Branches */}
      <StudentExcelImportPanel
        mode="ADMIN"
        branches={branches}
        semesters={semesters}
        existingStudents={students}
        onImportCompleted={loadData}
      />

      {/* Branch-Wise Student Statistics Table */}
      <section className="card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
          <h2 className="section-title">Branch Student Counts</h2>
          <div className="no-print flex flex-wrap gap-1.5" role="group" aria-label="Filter student statistics by level">
            {(['ALL', 'DIPLOMA', 'DEGREE'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                aria-pressed={levelFilter === lvl && !selectedBranchId}
                onClick={() => {
                  setLevelFilter(lvl);
                  handleSelectBranch(null);
                }}
                className={`min-h-[34px] rounded-lg px-3 py-1 text-xs font-semibold transition ${
                  levelFilter === lvl && !selectedBranchId
                    ? 'bg-[#2563EB] text-white dark:bg-[#2563EB]'
                    : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#1D4ED8] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-white'
                }`}
              >
                {lvl === 'ALL' ? 'All Levels' : lvl}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <LoadingSkeleton rows={4} />
        ) : branchStats.length === 0 && unassignedStudents.length === 0 ? (
          <EmptyState
            compact
            title="No branch student data"
            message="Configure branches or sync student records to view per-branch statistics."
          />
        ) : (
          <div tabIndex={0} role="region" aria-label="Branch-wise student statistics" className="table-shell">
            <table className="min-w-[820px]">
              <caption className="sr-only">Branch-Wise Student Enrollment Statistics</caption>
              <thead>
                <tr>
                  <th scope="col">Level</th>
                  <th scope="col">Branch</th>
                  <th scope="col">Total</th>
                  <th scope="col">Active / Inactive</th>
                  <th scope="col">Class-Wise</th>
                  <th scope="col">Year-Wise</th>
                  <th scope="col">Semester-Wise</th>
                  <th scope="col" className="no-print text-right">Roster</th>
                </tr>
              </thead>
              <tbody>
                {branchStats.map((row) => {
                  const selected = selectedBranchId === row.branch.id;
                  return (
                    <tr
                      key={row.branch.id}
                      className={selected ? 'bg-[#EFF6FF]/70 dark:bg-[#172554]' : ''}
                    >
                      <td>
                        <span className={row.branch.academic_level === 'DIPLOMA' ? 'badge-amethyst' : 'badge-green'}>
                          {row.branch.academic_level}
                        </span>
                      </td>
                      <td className="font-bold">
                        {row.branch.branch_name}{' '}
                        <span className="text-[11px] font-normal text-[#64748B] dark:text-[#8294BC]">({row.branch.branch_code})</span>
                      </td>
                      <td className="tabular-nums text-base font-extrabold text-[#2563EB] dark:text-[#00E5FF]">{row.total}</td>
                      <td className="text-xs whitespace-nowrap">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-300">{row.active} active</span>
                        {row.inactive > 0 && <span className="ml-1 text-rose-700 dark:text-rose-400">/ {row.inactive} inactive</span>}
                      </td>
                      <td className="text-xs">
                        {row.classWise.length === 0 ? '—' : row.classWise.map((c) => `${c.label}:${c.count}`).join(', ')}
                      </td>
                      <td className="text-xs">
                        {row.yearWise.length === 0 ? '—' : row.yearWise.map((y) => `${y.label}:${y.count}`).join(', ')}
                      </td>
                      <td className="text-xs">
                        {row.semWise.length === 0 ? '—' : row.semWise.map((s) => `${s.label}:${s.count}`).join(', ')}
                      </td>
                      <td className="no-print text-right">
                        <button
                          type="button"
                          onClick={() => handleSelectBranch(selected ? null : row.branch.id)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{selected ? 'Clear' : 'Inspect'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {unassignedStudents.length > 0 && (
                  <tr className={selectedBranchId === 'UNASSIGNED' ? 'bg-amber-50 dark:bg-amber-950/35' : ''}>
                    <td><span className="badge-amber">UNASSIGNED</span></td>
                    <td className="font-bold">Shared Branch Name Without Level Tag</td>
                    <td className="tabular-nums text-base font-extrabold text-amber-700 dark:text-amber-300">{unassignedStudents.length}</td>
                    <td className="text-xs">—</td>
                    <td className="text-xs">{summarizeGroup(unassignedStudents, (s) => s.class_name).map((c) => `${c.label}:${c.count}`).join(', ')}</td>
                    <td className="text-xs">{summarizeGroup(unassignedStudents, (s) => s.year).map((y) => `${y.label}:${y.count}`).join(', ')}</td>
                    <td className="text-xs">{summarizeGroup(unassignedStudents, (s) => `Sem ${s.semester}`).map((s) => `${s.label}:${s.count}`).join(', ')}</td>
                    <td className="no-print text-right">
                      <button
                        type="button"
                        onClick={() => handleSelectBranch(selectedBranchId === 'UNASSIGNED' ? null : 'UNASSIGNED')}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{selectedBranchId === 'UNASSIGNED' ? 'Clear' : 'Inspect'}</span>
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Drilldown Student Roster */}
      <section className="card-fintech space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
          <div>
            <h2 className="section-title">{selectedBranchLabel}</h2>
            <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
              Showing <strong className="tabular-nums">{filteredRoster.length}</strong> student record(s)
            </p>
          </div>
          {hasRosterFilters && (
            <button
              type="button"
              onClick={() => {
                setLevelFilter('ALL');
                handleSelectBranch(null);
                setSearchTerm('');
              }}
              className="no-print btn-fintech-secondary text-xs self-start sm:self-auto"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reset Filters</span>
            </button>
          )}
        </div>

        <div className="no-print grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
          <div>
            <label htmlFor="adm-stu-level" className="form-label">Course Type</label>
            <CourseTypeSelect
              id="adm-stu-level"
              mode="filter"
              value={levelFilter}
              onChange={(lvl) => {
                const nextLevel = (lvl || 'ALL') as 'ALL' | AcademicLevel;
                setLevelFilter(nextLevel);
                handleSelectBranch(null);
                setClassFilter('');
                setYearFilter((prev) => resolveYearAfterCourseChange(prev, nextLevel, 'filter'));
                setSemesterFilter((prev) => resolveSemesterAfterCourseChange(prev, nextLevel, semesters, 'filter'));
              }}
            />
          </div>
          <div>
            <label htmlFor="adm-stu-branch" className="form-label">Branch</label>
            <BranchSelect
              id="adm-stu-branch"
              mode="filter"
              valueKey="id"
              value={selectedBranchId && selectedBranchId !== 'UNASSIGNED' ? selectedBranchId : ''}
              onChange={(branchId) => handleSelectBranch(branchId || null)}
              branches={branches}
              academicLevel={levelFilter}
            />
          </div>
          <div>
            <label htmlFor="adm-stu-search" className="form-label">Search Student</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
              <input
                id="adm-stu-search"
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Roll No, Name, Branch..."
                className="w-full !pl-9"
              />
            </div>
          </div>
          <div>
            <label htmlFor="adm-stu-year" className="form-label">Academic Year</label>
            <AcademicYearSelect
              id="adm-stu-year"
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
              existingValues={existingYears}
            />
          </div>
          <div>
            <label htmlFor="adm-stu-sem" className="form-label">Semester</label>
            <SemesterSelect
              id="adm-stu-sem"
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
            <label htmlFor="adm-stu-class" className="form-label">Class</label>
            <select id="adm-stu-class" value={classFilter} onChange={(e) => setClassFilter(e.target.value)} className="w-full">
              <option value="">All Classes</option>
              {classOpts.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </div>

        {loading ? (
          <LoadingSkeleton rows={4} />
        ) : filteredRoster.length === 0 ? (
          <EmptyState
            compact
            title="No students match your criteria"
            message="Adjust the search keyword, year, semester, or branch selection."
          />
        ) : (
          <>
          <div className="md:hidden space-y-3" aria-label="Student roster mobile list">
            {filteredRoster.slice(0, 200).map((s) => {
              const matched = studentBranchMap.get(s.id);
              const lvl = matched?.academic_level ?? s.academic_level ?? '—';
              const cred = credentialStatuses.get(s.id);
              const studentCode = cred?.student_code ?? s.student_code ?? null;
              const issued = Boolean(cred?.credential_issued_at ?? s.credential_issued_at ?? cred?.user_id ?? s.user_id);
              return (
                <div key={s.id} className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-4 space-y-2.5 dark:border-[#3B82F6]/20 dark:bg-[#111B40]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">{s.name}</div>
                      <div className="text-xs font-mono text-[#2563EB] dark:text-[#00E5FF]">
                        {studentCode ?? 'ID Pending'} · Roll {s.roll_no}
                      </div>
                    </div>
                    <span className={lvl === 'DIPLOMA' ? 'badge-amethyst shrink-0' : lvl === 'DEGREE' ? 'badge-green shrink-0' : 'badge-amber shrink-0'}>
                      {lvl}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                    <span>{matched?.branch_name ?? s.branch}</span>
                    <span>{formatAcademicYearLabel(s.year, 'short')} · {formatSemesterLabel(s.semester, semesters, 'short')} · {s.class_name}</span>
                    <span className={s.is_defaulter ? 'font-bold text-rose-700 dark:text-rose-400' : 'font-bold text-emerald-700 dark:text-emerald-300'}>
                      {Number(s.attendance_percentage ?? 100).toFixed(1)}%
                    </span>
                  </div>
                  <div className="text-xs text-[#64748B] dark:text-[#8294BC] truncate">
                    Email: {s.email || 'Not set'}
                  </div>
                  <div className="no-print flex flex-wrap items-center justify-between gap-2 border-t border-[#CBD5E1] pt-2 dark:border-[#3B82F6]/20">
                    <span className={issued ? 'badge-green' : 'badge-amber'}>
                      {issued ? 'Login Issued' : 'Not Issued'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button type="button" onClick={() => openEmailEditor(s)} className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]">
                        <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                        Email
                      </button>
                      <button type="button" onClick={() => setCredTarget(s)} className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]">
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                        {issued ? 'Reissue' : 'Issue'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div tabIndex={0} role="region" aria-label="Student roster" className="hidden md:block table-shell">
            <table className="min-w-[920px]">
              <caption className="sr-only">{selectedBranchLabel}</caption>
              <thead>
                <tr>
                  <th scope="col">Student ID</th>
                  <th scope="col">Roll No</th>
                  <th scope="col">Student Name</th>
                  <th scope="col">Course</th>
                  <th scope="col">Branch</th>
                  <th scope="col">Year / Sem / Class</th>
                  <th scope="col">Credentials</th>
                  <th scope="col">Password Status</th>
                  <th scope="col">Standing</th>
                  <th scope="col" className="no-print text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRoster.slice(0, 200).map((s) => {
                  const matched = studentBranchMap.get(s.id);
                  const lvl = matched?.academic_level ?? s.academic_level ?? '—';
                  const cred = credentialStatuses.get(s.id);
                  const studentCode = cred?.student_code ?? s.student_code ?? null;
                  const issued = Boolean(cred?.credential_issued_at ?? s.credential_issued_at ?? cred?.user_id ?? s.user_id);
                  const pendingFirstLogin = cred ? cred.must_change_password : false;
                  return (
                    <tr key={s.id}>
                      <td className="font-mono text-xs font-bold text-[#2563EB] dark:text-[#00E5FF]">{studentCode ?? '—'}</td>
                      <td className="font-mono text-xs font-bold">{s.roll_no}</td>
                      <td className="font-semibold">
                        <div>{s.name}</div>
                        <div className="text-[11px] font-normal text-[#64748B] dark:text-[#8294BC]">
                          {s.email || 'Email not set'}
                        </div>
                      </td>
                      <td>
                        <span className={lvl === 'DIPLOMA' ? 'badge-amethyst' : lvl === 'DEGREE' ? 'badge-green' : 'badge-amber'}>
                          {lvl}
                        </span>
                      </td>
                      <td>{matched?.branch_name ?? s.branch}</td>
                      <td className="text-xs">
                        {formatAcademicYearLabel(s.year, 'short')} · {formatSemesterLabel(s.semester, semesters, 'short')} · {s.class_name}
                      </td>
                      <td>
                        <span className={issued ? 'badge-green' : 'badge-amber'}>
                          {issued ? 'Issued' : 'Not Issued'}
                        </span>
                      </td>
                      <td>
                        {!issued ? (
                          <span className="text-xs text-[#64748B] dark:text-[#8294BC]">Pending Issue</span>
                        ) : pendingFirstLogin ? (
                          <span className="badge-amber">First Login Pending</span>
                        ) : (
                          <span className="badge-green">Personal Password Set</span>
                        )}
                      </td>
                      <td className="tabular-nums text-xs font-semibold">
                        <span className={s.is_defaulter ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-300'}>
                          {Number(s.attendance_percentage ?? 100).toFixed(1)}%
                        </span>
                      </td>
                      <td className="no-print text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => openEmailEditor(s)}
                            className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                          >
                            <Mail className="h-3 w-3" aria-hidden="true" />
                            Email
                          </button>
                          <button
                            type="button"
                            onClick={() => setCredTarget(s)}
                            className="btn-inline-action text-xs"
                          >
                            <KeyRound className="h-3 w-3" aria-hidden="true" />
                            {issued ? 'Reissue' : 'Issue'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
        {!loading && filteredRoster.length > 200 && (
          <p className="text-xs text-[#64748B] dark:text-[#8294BC]">
            Showing first 200 of {filteredRoster.length} matching records. Use filters or Institute Reports for complete Excel/PDF exports.
          </p>
        )}
      </section>

      <StudentCredentialModal
        student={credTarget}
        onClose={() => setCredTarget(null)}
        onIssued={loadData}
      />

      <ModalDialog
        open={Boolean(editEmailTarget)}
        onClose={() => setEditEmailTarget(null)}
        preventClose={savingEmail}
        title="Update Student Email"
      >
        {editEmailTarget && (
          <form onSubmit={handleSaveStudentEmail} className="space-y-4 text-xs sm:text-sm">
            <div className="rounded-xl border border-[#CBD5E1] bg-[#FAF8FE] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
              <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF]">{editEmailTarget.name}</div>
              <div className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">
                Roll {editEmailTarget.roll_no} · {editEmailTarget.branch} · {formatAcademicYearLabel(editEmailTarget.year, 'short')} · Sem {editEmailTarget.semester} ({editEmailTarget.class_name})
              </div>
            </div>
            {editEmailError && <p role="alert" className="alert-error text-xs">{editEmailError}</p>}
            <div>
              <label htmlFor="adm-stu-edit-email" className="form-label">Student Email Address</label>
              <input
                id="adm-stu-edit-email"
                type="email"
                value={editEmailValue}
                onChange={(e) => setEditEmailValue(e.target.value)}
                placeholder="student@amrit.edu.in (leave blank to clear)"
                className="w-full"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={savingEmail}
                onClick={() => setEditEmailTarget(null)}
                className="btn-fintech-secondary text-xs disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEmail}
                className="btn-fintech text-xs disabled:opacity-50"
              >
                {savingEmail ? 'Saving...' : 'Save Email'}
              </button>
            </div>
          </form>
        )}
      </ModalDialog>
    </div>
  );
};

export default AdminStudentsPage;
