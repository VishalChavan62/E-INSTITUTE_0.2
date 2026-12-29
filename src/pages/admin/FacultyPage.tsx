// src/pages/admin/FacultyPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import {
  BookOpen,
  Edit2,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import {
  isValidUuid,
  sanitizeErrorMessage,
  sanitizeText,
  validateEmail,
  validatePersonName,
  validateStrongPassword,
} from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import PasswordResetModal from '../../components/common/PasswordResetModal';
import PasswordStrengthMeter from '../../components/common/PasswordStrengthMeter';
import { PasswordResetTarget } from '../../lib/passwordManagement';
import {
  assignExistingFacultyToBranches,
  ExistingFacultyLookup,
  getFacultyBranchConflictError,
  lookupExistingStaffByEmail,
  provisionHodStaffAccount,
} from '../../lib/staffProvisioning';
import { invalidateCurrentFacultyContextCache } from '../../lib/facultyHelpers';
import { StatCard } from '../../components/ui/DashboardCard';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import {
  AcademicLevel,
  AdminFacultyBranchRow,
  AdminFacultyRow,
  AdminSubjectAllocationRow,
  assignFacultyBranches,
  BranchRow,
  buildFacultyBranchAssignmentsMap,
  facultyMatchesBranch,
  fetchAllPages,
  fetchBranchesSafe,
  fetchFacultyBranchesSafe,
  fetchFacultySafe,
  fetchProfilesSafe,
  formatBranchLabel,
  isMissingColumnError,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { fetchActiveSubjectAllocationsSafe, mutateWithOptionalFields } from '../../lib/subjectHelpers';

/* ─── MODULE 3: BRANCH-WISE FACULTY DIRECTORY & UNIQUE COUNT ────────────── */
export const FacultyList: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const navigate = useNavigate();

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [faculty, setFaculty] = useState<AdminFacultyRow[]>([]);
  const [facultyBranchRows, setFacultyBranchRows] = useState<AdminFacultyBranchRow[]>([]);
  const [allocations, setAllocations] = useState<AdminSubjectAllocationRow[]>([]);
  const [profileStatusByEmail, setProfileStatusByEmail] = useState<Map<string, string>>(new Map());
  const [profileRoleByEmail, setProfileRoleByEmail] = useState<Map<string, string>>(new Map());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 180);
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<AdminFacultyRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [passwordResetTarget, setPasswordResetTarget] = useState<PasswordResetTarget | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, fRes, fbRes, saRes, pRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchFacultySafe(),
      fetchFacultyBranchesSafe(),
      fetchActiveSubjectAllocationsSafe({ includeFaculty: false }),
      fetchProfilesSafe(),
    ]);

    const firstErr =
      bRes.error ||
      fRes.error ||
      fbRes.error ||
      saRes.error;
    if (firstErr) setError(firstErr);

    setBranches(bRes.data);
    setFaculty(fRes.data);
    setFacultyBranchRows(fbRes.data);
    setAllocations(saRes.error ? [] : (saRes.data as AdminSubjectAllocationRow[]));

    const statusMap = new Map<string, string>();
    const roleMap = new Map<string, string>();
    pRes.data.forEach((p) => {
      if (p.email && p.account_status) statusMap.set(normKey(p.email), p.account_status);
      if (p.email && p.role) roleMap.set(normKey(p.email), String(p.role).trim().toUpperCase());
    });
    setProfileStatusByEmail(statusMap);
    setProfileRoleByEmail(roleMap);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ADMIN') loadData();
  }, [role, loadData]);

  const subjectsByFacultyId = useMemo(() => {
    const map = new Map<string, Set<string>>();
    allocations.forEach((sa) => {
      const set = map.get(sa.faculty_id) ?? new Set<string>();
      const label = sa.subject_code ? `${sa.subject_name} (${sa.subject_code})` : sa.subject_name;
      set.add(label);
      map.set(sa.faculty_id, set);
    });
    return map;
  }, [allocations]);

  const { branchRows, unassignedFaculty, facultyBranchesMap } = useMemo(() => {
    const assignmentsMap = buildFacultyBranchAssignmentsMap(faculty, facultyBranchRows, branches);
    const countsByBranchId = new Map<string, { total: number; active: number }>();

    faculty.forEach((f) => {
      const assigned = assignmentsMap.get(f.id) ?? [];
      const profStatus = profileStatusByEmail.get(normKey(f.email));
      const effectiveActive = f.account_status !== 'INACTIVE' && profStatus !== 'DISABLED';
      assigned.forEach((matched) => {
        const cur = countsByBranchId.get(matched.id) ?? { total: 0, active: 0 };
        cur.total += 1;
        if (effectiveActive) cur.active += 1;
        countsByBranchId.set(matched.id, cur);
      });
    });

    const unassigned = faculty.filter((f) => (assignmentsMap.get(f.id) ?? []).length === 0);
    const rows = branches
      .filter((b) => levelFilter === 'ALL' || b.academic_level === levelFilter)
      .map((branch) => {
        const c = countsByBranchId.get(branch.id) ?? { total: 0, active: 0 };
        return { branch, total: c.total, active: c.active };
      });

    return { branchRows: rows, unassignedFaculty: unassigned, facultyBranchesMap: assignmentsMap };
  }, [faculty, facultyBranchRows, branches, levelFilter, profileStatusByEmail]);

  const activeBranchTitle = useMemo(() => {
    if (!selectedBranchId) return 'Complete Institute Faculty Roster';
    if (selectedBranchId === 'UNASSIGNED') return 'Untagged / Shared-Branch Faculty';
    const b = branches.find((br) => br.id === selectedBranchId);
    return b ? `${b.academic_level} · ${b.branch_name} (${b.branch_code}) Faculty` : 'Branch Faculty';
  }, [selectedBranchId, branches]);

  const displayedFaculty = useMemo(() => {
    const targetBranch =
      selectedBranchId && selectedBranchId !== 'UNASSIGNED'
        ? branches.find((br) => br.id === selectedBranchId) ?? null
        : null;

    return faculty.filter((f) => {
      const assigned = facultyBranchesMap.get(f.id) ?? [];
      if (selectedBranchId === 'UNASSIGNED') {
        if (assigned.length > 0) return false;
      } else if (selectedBranchId) {
        if (targetBranch) {
          if (!facultyMatchesBranch(f, targetBranch, facultyBranchesMap, branches)) return false;
        } else if (!assigned.some((b) => b.id === selectedBranchId)) {
          return false;
        }
      } else if (levelFilter !== 'ALL') {
        const matchesLvl =
          assigned.some((b) => b.academic_level === levelFilter) || f.academic_level === levelFilter;
        if (!matchesLvl) return false;
      }

      if (debouncedSearchTerm.trim()) {
        const q = debouncedSearchTerm.trim().toLowerCase();
        const subjList = Array.from(subjectsByFacultyId.get(f.id) ?? []).join(' ').toLowerCase();
        const branchSearch = assigned.map((b) => `${b.academic_level} ${b.branch_name} ${b.branch_code}`).join(' ').toLowerCase();
        const hit =
          f.name.toLowerCase().includes(q) ||
          f.email.toLowerCase().includes(q) ||
          (f.employee_id ?? '').toLowerCase().includes(q) ||
          (f.department ?? '').toLowerCase().includes(q) ||
          branchSearch.includes(q) ||
          (f.designation ?? '').toLowerCase().includes(q) ||
          subjList.includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [faculty, facultyBranchesMap, branches, selectedBranchId, levelFilter, debouncedSearchTerm, subjectsByFacultyId]);

  const handleConfirmDeleteFaculty = async () => {
    if (deleting || !deleteTarget) return;
    const assignedSubjects = subjectsByFacultyId.get(deleteTarget.id);
    if (assignedSubjects && assignedSubjects.size > 0) {
      setError(
        `Cannot delete "${deleteTarget.name}" because ${assignedSubjects.size} active subject allocation(s) exist (${Array.from(assignedSubjects).join(', ')}). Reassign or remove allocations first.`
      );
      setDeleteTarget(null);
      return;
    }
    setDeleting(true);
    setError(null);
    const { error: delErr } = await supabase.from('faculty').delete().eq('id', deleteTarget.id);
    if (delErr) {
      setDeleting(false);
      setError(sanitizeErrorMessage(delErr, 'Failed to delete faculty member.'));
      setDeleteTarget(null);
      return;
    }
    // Keep portal profiles synchronized when deleting a provisioned faculty user
    await supabase.from('profiles').delete().eq('id', deleteTarget.id);
    invalidateCurrentFacultyContextCache();
    setDeleting(false);
    const deletedName = deleteTarget.name;
    setDeleteTarget(null);
    setSuccess(`Removed faculty profile "${deletedName}".`);
    await loadData();
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const diplomaFacCount = faculty.filter((f) =>
    (facultyBranchesMap.get(f.id) ?? []).some((b) => b.academic_level === 'DIPLOMA')
  ).length;
  const degreeFacCount = faculty.filter((f) =>
    (facultyBranchesMap.get(f.id) ?? []).some((b) => b.academic_level === 'DEGREE')
  ).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Faculty Management"
        backTo="/admin"
        actions={
          <>
            <button type="button" onClick={loadData} className="btn-fintech-secondary text-xs sm:text-sm">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button type="button" onClick={() => navigate('/admin/faculty/create')} className="btn-fintech text-xs sm:text-sm">
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add Faculty</span>
            </button>
          </>
        }
      />

      {error && <div role="alert" className="alert-error">{error}</div>}
      {success && <div role="status" className="alert-success">{success}</div>}

      {/* Top KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Unique Institute Faculty" value={faculty.length} icon={Users} />
        <StatCard label="Diploma Wing Faculty" value={diplomaFacCount} icon={Layers} />
        <StatCard label="Degree Wing Faculty" value={degreeFacCount} icon={BookOpen} />
        <StatCard label="Unassigned Level" value={unassignedFaculty.length} accent="amber" icon={GraduationCap} />
      </div>

      {/* Branch-Wise Faculty Count Table */}
      <section className="card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
          <h2 className="section-title">Branch Faculty Counts</h2>
          <div className="no-print flex flex-wrap gap-1.5" role="group" aria-label="Filter faculty counts by level">
            {(['ALL', 'DIPLOMA', 'DEGREE'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                aria-pressed={levelFilter === lvl && !selectedBranchId}
                onClick={() => {
                  setLevelFilter(lvl);
                  setSelectedBranchId(null);
                }}
                className={`min-h-[34px] rounded-lg px-3 py-1 text-xs font-semibold transition ${levelFilter === lvl && !selectedBranchId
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
        ) : branchRows.length === 0 && unassignedFaculty.length === 0 ? (
          <EmptyState
            compact
            title="No branch faculty breakdown available"
            message="Configure branches and assign faculty members to view per-branch breakdown."
          />
        ) : (
          <div tabIndex={0} role="region" aria-label="Branch-wise faculty counts" className="table-shell">
            <table className="min-w-[660px]">
              <caption className="sr-only">Faculty Count by Academic Level and Branch</caption>
              <thead>
                <tr>
                  <th scope="col">Academic Level</th>
                  <th scope="col">Branch</th>
                  <th scope="col">Branch Code</th>
                  <th scope="col">Faculty Count</th>
                  <th scope="col">Active Status</th>
                  <th scope="col" className="no-print text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {branchRows.map((row) => {
                  const isSelected = selectedBranchId === row.branch.id;
                  return (
                    <tr
                      key={row.branch.id}
                      className={isSelected ? 'bg-[#EFF6FF]/70 dark:bg-[#172554]' : ''}
                    >
                      <td>
                        <span className={row.branch.academic_level === 'DIPLOMA' ? 'badge-amethyst' : 'badge-green'}>
                          {row.branch.academic_level}
                        </span>
                      </td>
                      <td className="font-bold">{row.branch.branch_name}</td>
                      <td className="font-mono text-xs text-[#64748B] dark:text-[#B8C7E8]">{row.branch.branch_code}</td>
                      <td className="tabular-nums text-base font-extrabold text-[#2563EB] dark:text-[#00E5FF]">
                        {row.total}
                      </td>
                      <td className="text-xs text-[#475569] dark:text-[#B8C7E8]">{row.active} active</td>
                      <td className="no-print text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedBranchId(isSelected ? null : row.branch.id)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{isSelected ? 'Show All' : 'View Faculty'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {unassignedFaculty.length > 0 && (
                  <tr className={selectedBranchId === 'UNASSIGNED' ? 'bg-amber-50 dark:bg-amber-950/35' : ''}>
                    <td>
                      <span className="badge-amber">UNASSIGNED</span>
                    </td>
                    <td className="font-bold">Unassigned Branch Level</td>
                    <td className="font-mono text-xs">—</td>
                    <td className="tabular-nums text-base font-extrabold text-amber-700 dark:text-amber-300">
                      {unassignedFaculty.length}
                    </td>
                    <td className="text-xs">Needs level assignment</td>
                    <td className="no-print text-right">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedBranchId(selectedBranchId === 'UNASSIGNED' ? null : 'UNASSIGNED')
                        }
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{selectedBranchId === 'UNASSIGNED' ? 'Show All' : 'Inspect'}</span>
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Faculty Details Drilldown List */}
      <section className="card-fintech space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
          <div>
            <h2 className="section-title">{activeBranchTitle}</h2>
            <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
              Showing <strong className="tabular-nums">{displayedFaculty.length}</strong> unique faculty member(s)
            </p>
          </div>
          <div className="no-print flex flex-wrap items-end gap-2">
            {selectedBranchId && (
              <button
                type="button"
                onClick={() => setSelectedBranchId(null)}
                className="btn-fintech-secondary text-xs"
              >
                Show All Branches
              </button>
            )}
            <div className="w-full sm:w-64">
              <label htmlFor="faculty-roster-search" className="sr-only">
                Search faculty name, ID, email, or subject
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
                <input
                  id="faculty-roster-search"
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search name, ID, email, subject..."
                  className="w-full !pl-9"
                />
              </div>
            </div>
          </div>
        </div>

        {loading ? (
          <LoadingSkeleton rows={4} />
        ) : displayedFaculty.length === 0 ? (
          <EmptyState
            compact
            title="No faculty members found"
            message="No faculty records match the selected branch or search filter."
            action={
              (searchTerm || selectedBranchId) ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    setSelectedBranchId(null);
                  }}
                  className="btn-fintech-secondary text-xs"
                >
                  Clear Filters
                </button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="md:hidden space-y-3" aria-label="Faculty mobile list">
              {displayedFaculty.map((f) => {
                const assignedBranches = facultyBranchesMap.get(f.id) ?? [];
                const matchedBranch = assignedBranches[0] ?? null;
                const branchSummaryLabel =
                  assignedBranches.length > 0
                    ? assignedBranches.map((b) => formatBranchLabel(b, true)).join(', ')
                    : `${f.department ?? 'Unassigned'} (${f.academic_level ?? 'Unassigned'})`;
                const assignedSubjs = Array.from(subjectsByFacultyId.get(f.id) ?? []);
                const profStatus = profileStatusByEmail.get(normKey(f.email));
                const effectiveStatus = profStatus === 'DISABLED' ? 'DISABLED' : f.account_status ?? 'ACTIVE';
                return (
                  <div key={f.id} className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-4 space-y-2.5 dark:border-[#3B82F6]/20 dark:bg-[#111B40]">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">{f.name}</div>
                        <div className="text-xs text-[#475569] dark:text-[#B8C7E8] truncate">{f.email}</div>
                      </div>
                      <span className={effectiveStatus === 'ACTIVE' ? 'badge-green shrink-0' : 'badge-rose shrink-0'}>
                        {effectiveStatus}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-xs">
                      {assignedBranches.length > 0 ? (
                        assignedBranches.map((b, idx) => (
                          <span key={b.id} className={b.academic_level === 'DIPLOMA' ? 'badge-amethyst text-[11px]' : 'badge-green text-[11px]'}>
                            {b.academic_level} · {b.branch_name}
                            {assignedBranches.length > 1 && idx === 0 ? ' (Primary)' : ''}
                          </span>
                        ))
                      ) : (
                        <span className="text-[#475569] dark:text-[#B8C7E8]">{branchSummaryLabel}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                      <span>{f.designation || 'Faculty'}</span>
                      {f.employee_id && <span className="font-mono">ID: {f.employee_id}</span>}
                    </div>
                    {assignedSubjs.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {assignedSubjs.slice(0, 3).map((s) => (
                          <span key={s} className="badge-amethyst text-[11px]">{s}</span>
                        ))}
                        {assignedSubjs.length > 3 && (
                          <span className="text-xs font-semibold text-[#2563EB] dark:text-[#00E5FF]">+{assignedSubjs.length - 3} more</span>
                        )}
                      </div>
                    )}
                    <div className="no-print flex flex-wrap gap-2 border-t border-[#CBD5E1] pt-2 dark:border-[#3B82F6]/20">
                      <Link
                        to={`/admin/faculty/edit/${f.id}`}
                        aria-label={`Edit ${f.name}`}
                        className="btn-inline-action flex-1 text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          const resolvedRole = profileRoleByEmail.get(normKey(f.email)) === 'LAB_ASSISTANT' ? 'LAB_ASSISTANT' : 'FACULTY';
                          setPasswordResetTarget({
                            id: f.id,
                            userId: f.id,
                            name: f.name,
                            email: f.email,
                            role: resolvedRole,
                            branchLabel: branchSummaryLabel,
                          });
                        }}
                        aria-label={`Reset Password for ${f.name}`}
                        className="btn-inline-action flex-1 text-xs text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Reset Password</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(f)}
                        aria-label={`Delete ${f.name}`}
                        className="btn-inline-action flex-1 text-xs text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div tabIndex={0} role="region" aria-label="Faculty member details" className="hidden md:block table-shell">
              <table className="min-w-[860px]">
                <caption className="sr-only">{activeBranchTitle}</caption>
                <thead>
                  <tr>
                    <th scope="col">Faculty Name</th>
                    <th scope="col">Employee ID</th>
                    <th scope="col">Email</th>
                    <th scope="col">Department / Level</th>
                    <th scope="col">Designation</th>
                    <th scope="col">Status</th>
                    <th scope="col">Assigned Subjects</th>
                    <th scope="col" className="no-print text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedFaculty.map((f) => {
                    const assignedBranches = facultyBranchesMap.get(f.id) ?? [];
                    const branchSummaryLabel =
                      assignedBranches.length > 0
                        ? assignedBranches.map((b) => formatBranchLabel(b, true)).join(', ')
                        : f.department ?? 'Unassigned';
                    const assignedSubjs = Array.from(subjectsByFacultyId.get(f.id) ?? []);
                    const profStatus = profileStatusByEmail.get(normKey(f.email));
                    const effectiveStatus =
                      profStatus === 'DISABLED' ? 'DISABLED' : f.account_status ?? 'ACTIVE';
                    return (
                      <tr key={f.id}>
                        <td className="font-bold">{f.name}</td>
                        <td className="font-mono text-xs">{f.employee_id || '—'}</td>
                        <td className="text-xs text-[#475569] dark:text-[#B8C7E8]">{f.email}</td>
                        <td>
                          {assignedBranches.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {assignedBranches.map((b, idx) => (
                                <span
                                  key={b.id}
                                  className={b.academic_level === 'DIPLOMA' ? 'badge-amethyst text-[11px]' : 'badge-green text-[11px]'}
                                >
                                  {b.academic_level} · {b.branch_name}
                                  {assignedBranches.length > 1 && idx === 0 ? ' ★' : ''}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <>
                              <div className="font-medium">{f.department ?? '—'}</div>
                              <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">
                                {f.academic_level ?? 'Unassigned Level'}
                              </div>
                            </>
                          )}
                        </td>
                        <td className="text-xs">{f.designation || 'Faculty'}</td>
                        <td>
                          <span className={effectiveStatus === 'ACTIVE' ? 'badge-green' : 'badge-rose'}>
                            {effectiveStatus}
                          </span>
                        </td>
                        <td className="max-w-xs">
                          {assignedSubjs.length === 0 ? (
                            <span className="text-xs text-[#64748B] dark:text-[#8294BC]">None assigned</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1" title={assignedSubjs.join(', ')}>
                              {assignedSubjs.slice(0, 3).map((s) => (
                                <span key={s} className="badge-amethyst text-[11px]">{s}</span>
                              ))}
                              {assignedSubjs.length > 3 && (
                                <span className="text-[11px] font-semibold text-[#2563EB] dark:text-[#00E5FF]">
                                  +{assignedSubjs.length - 3} more
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="no-print whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <Link
                              to={`/admin/faculty/edit/${f.id}`}
                              aria-label={`Edit ${f.name}`}
                              className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                            >
                              <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Edit</span>
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                const resolvedRole = profileRoleByEmail.get(normKey(f.email)) === 'LAB_ASSISTANT' ? 'LAB_ASSISTANT' : 'FACULTY';
                                setPasswordResetTarget({
                                  id: f.id,
                                  userId: f.id,
                                  name: f.name,
                                  email: f.email,
                                  role: resolvedRole,
                                  branchLabel: branchSummaryLabel,
                                });
                              }}
                              aria-label={`Reset Password for ${f.name}`}
                              className="btn-inline-action text-xs text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
                            >
                              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Reset Password</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(f)}
                              aria-label={`Delete ${f.name}`}
                              className="btn-inline-action text-xs text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Delete</span>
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
      </section>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDeleteFaculty}
        title="Delete Faculty Profile"
        message={`Remove faculty profile "${deleteTarget?.name ?? ''}"? Assigned subject allocations linked to this faculty profile will also be affected.`}
        confirmLabel="Delete Faculty"
        loading={deleting}
        variant="danger"
      />

      <PasswordResetModal
        target={passwordResetTarget}
        onClose={() => setPasswordResetTarget(null)}
        onSuccess={async (target) => {
          setSuccess(
            `Temporary password updated for ${target.role === 'LAB_ASSISTANT' ? 'Lab Assistant' : 'Faculty'} "${target.name}" (${target.email}). First-login password setup is required next.`
          );
          await loadData();
        }}
      />
    </div>
  );
};

/* ─── ADMIN CREATE / EDIT FACULTY FORM ─────────────────────────────────── */
export const FacultyForm: React.FC = () => {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { role } = React.useContext(AuthContext);
  const isEditing = Boolean(id);

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [originalEmail, setOriginalEmail] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [designation, setDesignation] = useState('');
  const [selectedBranchIds, setSelectedBranchIds] = useState<string[]>([]);
  const [primaryBranchId, setPrimaryBranchId] = useState('');
  const [legacyDepartment, setLegacyDepartment] = useState('');
  const [accountStatus, setAccountStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [existingMatch, setExistingMatch] = useState<ExistingFacultyLookup | null>(null);
  const [checkingExisting, setCheckingExisting] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const submitLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'ADMIN') return;
    const loadInit = async () => {
      setLoading(true);
      setLoadFailed(false);
      if (id && !isValidUuid(id)) {
        setError('Invalid faculty identifier.');
        setLoadFailed(true);
        setLoading(false);
        return;
      }

      const [bRes, fbRes] = await Promise.all([
        fetchBranchesSafe(),
        id ? fetchFacultyBranchesSafe({ facultyId: id }) : Promise.resolve({ data: [], migrationPending: false, error: null }),
      ]);
      setBranches(bRes.data);

      if (id) {
        const extRes = await supabase
          .from('faculty')
          .select('id,name,email,department,employee_id,designation,account_status,academic_level,branch_id')
          .eq('id', id)
          .maybeSingle();

        let row = extRes.data as AdminFacultyRow | null;
        if (extRes.error && isMissingColumnError(extRes.error)) {
          const fb = await supabase.from('faculty').select('id,name,email,department').eq('id', id).maybeSingle();
          row = fb.data as AdminFacultyRow | null;
        }

        if (!row) {
          setError('Faculty record not found.');
          setLoadFailed(true);
          setLoading(false);
          return;
        }

        setName(row.name);
        setEmail(row.email);
        setOriginalEmail(row.email ?? '');
        setEmployeeId(row.employee_id ?? '');
        setDesignation(row.designation ?? '');
        setLegacyDepartment(row.department ?? '');
        setAccountStatus(row.account_status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE');

        const activeFbIds = fbRes.data.map((r) => r.branch_id).filter(Boolean);
        const primaryRow = fbRes.data.find((r) => r.is_primary);
        const matchedPrimary = resolveRecordBranch(
          { branch_id: row.branch_id, academic_level: row.academic_level, branchName: row.department },
          bRes.data
        );

        const combinedIds = Array.from(
          new Set([
            ...activeFbIds,
            ...(matchedPrimary ? [matchedPrimary.id] : []),
          ])
        );
        setSelectedBranchIds(combinedIds);
        setPrimaryBranchId(primaryRow?.branch_id ?? matchedPrimary?.id ?? combinedIds[0] ?? '');
      }
      setLoading(false);
    };
    loadInit();
  }, [id, role]);

  const diplomaBranches = useMemo(
    () => branches.filter((b) => b.academic_level === 'DIPLOMA' && (b.status === 'ACTIVE' || selectedBranchIds.includes(b.id))),
    [branches, selectedBranchIds]
  );
  const degreeBranches = useMemo(
    () => branches.filter((b) => b.academic_level === 'DEGREE' && (b.status === 'ACTIVE' || selectedBranchIds.includes(b.id))),
    [branches, selectedBranchIds]
  );

  const toggleBranchSelection = (bid: string) => {
    setSelectedBranchIds((prev) => {
      const exists = prev.includes(bid);
      const next = exists ? prev.filter((x) => x !== bid) : [...prev, bid];
      if (!exists && !primaryBranchId) {
        setPrimaryBranchId(bid);
      } else if (exists && primaryBranchId === bid) {
        setPrimaryBranchId(next[0] ?? '');
      }
      return next;
    });
  };

  const inspectEmailAvailability = useCallback(
    async (rawEmail: string): Promise<ExistingFacultyLookup | null> => {
      if (isEditing) return null;
      const check = validateEmail(rawEmail);
      if (!check.valid) {
        setExistingMatch(null);
        return null;
      }
      setCheckingExisting(true);
      try {
        const res = await lookupExistingStaffByEmail(check.value, branches);
        if (res.exists) {
          setExistingMatch(res);
          if (res.isFaculty) {
            if (res.name && !name.trim()) setName(res.name);
            if (res.employeeId && !employeeId.trim()) setEmployeeId(res.employeeId);
            if (res.assignedBranchIds.length > 0) {
              setSelectedBranchIds((prev) => Array.from(new Set([...res.assignedBranchIds, ...prev])));
              setPrimaryBranchId((prev) => prev || res.branchId || res.assignedBranchIds[0] || '');
            }
          }
        } else {
          setExistingMatch(null);
        }
        return res;
      } finally {
        setCheckingExisting(false);
      }
    },
    [isEditing, branches, name, employeeId]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || saving || loadFailed || checkingExisting) return;
    setError(null);

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      setError(emailCheck.error || 'Invalid email address.');
      return;
    }

    const effectivePrimaryId =
      primaryBranchId && selectedBranchIds.includes(primaryBranchId)
        ? primaryBranchId
        : (selectedBranchIds[0] ?? '');
    const selectedPrimaryBranch = branches.find((b) => b.id === effectivePrimaryId) ?? null;
    const deptName = selectedPrimaryBranch?.branch_name ?? (sanitizeText(legacyDepartment, 80) || null);

    // Inspect existing Faculty account before validating name/password so multi-branch linking auto-fills name & skips password
    const lookup =
      !isEditing
        ? (existingMatch?.exists && existingMatch.facultyId
            ? existingMatch
            : await inspectEmailAvailability(emailCheck.value))
        : null;

    if (!isEditing && lookup?.exists && !lookup.isFaculty) {
      setError(
        `Cannot reuse "${emailCheck.value}": this email already belongs to an existing ${lookup.role || 'portal'} account.`
      );
      return;
    }

    const effectiveName = name.trim() || (!isEditing ? lookup?.name ?? '' : '');
    const nameCheck = validatePersonName(effectiveName, 'Faculty name');
    if (!nameCheck.valid) {
      setError(nameCheck.error || 'Invalid faculty name.');
      return;
    }

    if (!isEditing) {
      if (selectedBranchIds.length === 0 && branches.length > 0) {
        setError('Please select at least one active branch for this Faculty member.');
        return;
      }
      if (!deptName) {
        setError('Please select at least one branch or enter a department name.');
        return;
      }

      if (lookup?.exists && lookup.isFaculty && lookup.facultyId) {
        const branchConflict = getFacultyBranchConflictError(
          selectedBranchIds,
          lookup.assignedBranchIds,
          branches
        );
        if (branchConflict) {
          setError(branchConflict);
          return;
        }

        submitLockRef.current = true;
        setSaving(true);
        try {
          const cleanEmpId = sanitizeText(employeeId, 40) || undefined;
          const assignRes = await assignExistingFacultyToBranches({
            facultyId: lookup.facultyId,
            email: emailCheck.value,
            branchIds: selectedBranchIds,
            primaryBranchId: effectivePrimaryId || lookup.branchId || selectedBranchIds[0],
            name: nameCheck.value,
            employeeId: cleanEmpId,
            appendToExisting: true,
            requireNewBranch: true,
            existingAssignedBranchIds: lookup.assignedBranchIds,
            branches,
          });
          if (!assignRes.ok) {
            setError(assignRes.error || 'Unable to assign existing Faculty to the selected branch(es).');
            return;
          }
          const cleanDesig = sanitizeText(designation, 80) || null;
          if (cleanDesig) {
            await mutateWithOptionalFields(
              { designation: cleanDesig },
              { employee_id: cleanEmpId ?? null },
              async (patch) => await supabase.from('faculty').update(patch).eq('id', lookup.facultyId!)
            );
          }
          invalidateCurrentFacultyContextCache();
          navigate('/admin/faculty');
        } finally {
          submitLockRef.current = false;
          setSaving(false);
        }
        return;
      }

      const pwCheck = validateStrongPassword(password, emailCheck.value);
      if (!pwCheck.valid) {
        setError(pwCheck.error || 'Please set a valid temporary login password.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Confirm Password does not match Initial Password.');
        return;
      }

      submitLockRef.current = true;
      setSaving(true);
      try {
        const cleanEmpId = sanitizeText(employeeId, 40) || null;
        const provRes = await provisionHodStaffAccount({
          name: nameCheck.value,
          email: emailCheck.value,
          password,
          staffRole: 'FACULTY',
          department: deptName,
          branchId: selectedPrimaryBranch?.id ?? null,
          branchIds: selectedBranchIds,
          academicLevel: selectedPrimaryBranch?.academic_level ?? 'DIPLOMA',
          employeeId: cleanEmpId,
          accountStatus,
        });

        if (!provRes.ok) {
          if (provRes.clearPasswords) {
            setPassword('');
            setConfirmPassword('');
          }
          setError(provRes.error || 'Unable to provision faculty login and profile.');
          return;
        }

        const cleanDesig = sanitizeText(designation, 80) || null;
        if (provRes.userId && cleanDesig) {
          await mutateWithOptionalFields(
            { designation: cleanDesig },
            { employee_id: cleanEmpId },
            async (patch) => await supabase.from('faculty').update(patch).eq('id', provRes.userId!)
          );
        }

        if (provRes.userId && accountStatus === 'INACTIVE' && provRes.method !== 'edge') {
          await supabase.from('profiles').update({ account_status: 'DISABLED' }).eq('id', provRes.userId);
        }

        invalidateCurrentFacultyContextCache();
        setPassword('');
        setConfirmPassword('');
        navigate('/admin/faculty');
      } finally {
        submitLockRef.current = false;
        setSaving(false);
      }
      return;
    }

    if (selectedBranchIds.length === 0 && branches.length > 0) {
      setError('Select at least one active branch for this Faculty member.');
      return;
    }

    submitLockRef.current = true;
    setSaving(true);
    try {
      const fullPayload = {
        name: nameCheck.value,
        email: emailCheck.value,
        employee_id: sanitizeText(employeeId, 40) || null,
        designation: sanitizeText(designation, 80) || null,
        department: deptName,
        academic_level: selectedPrimaryBranch?.academic_level ?? 'DIPLOMA',
        branch_id: selectedPrimaryBranch?.id ?? null,
        account_status: accountStatus,
      };

      let saveRes = await supabase.from('faculty').update(fullPayload).eq('id', id!);

      if (saveRes.error && isMissingColumnError(saveRes.error)) {
        const fallbackPayload = {
          name: nameCheck.value,
          email: emailCheck.value,
          department: deptName,
        };
        saveRes = await supabase.from('faculty').update(fallbackPayload).eq('id', id!);
      }

      if (saveRes.error) {
        setError(sanitizeErrorMessage(saveRes.error, 'Unable to save faculty record.'));
        return;
      }

      if (selectedBranchIds.length > 0) {
        const mbRes = await assignFacultyBranches({
          facultyId: id!,
          branchIds: selectedBranchIds,
          primaryBranchId: effectivePrimaryId || selectedBranchIds[0],
          branches,
        });
        if (!mbRes.ok) {
          setError(mbRes.error || 'Failed to save multi-branch assignments.');
          return;
        }
      }

      const profPatch = {
        email: emailCheck.value,
        account_status: accountStatus === 'ACTIVE' ? 'ACTIVE' : 'DISABLED',
      };
      const { data: profUpdatedById } = await supabase
        .from('profiles')
        .update(profPatch)
        .eq('id', id!)
        .select('id')
        .maybeSingle();

      // If legacy faculty.id != profiles.id, keep profiles status synced by email without losing login link
      if (!profUpdatedById && originalEmail.trim()) {
        await supabase
          .from('profiles')
          .update({ account_status: profPatch.account_status })
          .ilike('email', originalEmail.trim().toLowerCase());
      }

      invalidateCurrentFacultyContextCache();
      navigate('/admin/faculty');
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const isLinkingExistingFaculty = Boolean(!isEditing && existingMatch?.exists && existingMatch.isFaculty);

  return (
    <div className="space-y-6">
      <PageHeader
        title={isEditing ? 'Edit Faculty Member' : isLinkingExistingFaculty ? 'Assign Branches to Faculty' : 'Add Faculty Member'}
        backTo="/admin/faculty"
        backLabel="Back to Faculty"
      />

      {error && <div role="alert" className="alert-error max-w-3xl">{error}</div>}

      {loading ? (
        <div className="max-w-3xl">
          <LoadingSkeleton rows={4} />
        </div>
      ) : loadFailed ? (
        <div role="alert" className="alert-error max-w-3xl">
          {error || 'Unable to load faculty profile.'}
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="card-fintech max-w-3xl space-y-5">
          {!isEditing && existingMatch?.exists && (
            <div
              role="status"
              className={
                existingMatch.isFaculty
                  ? 'rounded-xl border border-cyan-500/40 bg-cyan-50 p-3.5 text-xs text-cyan-950 dark:bg-[#0D213F] dark:text-cyan-100'
                  : 'alert-error'
              }
            >
              {existingMatch.isFaculty ? (
                <>
                  <strong>Existing Faculty Account Detected ({existingMatch.name || existingMatch.email}):</strong>{' '}
                  No duplicate login will be created. Select any additional branches below — their existing email &amp; password stay intact.
                </>
              ) : (
                <>
                  Email belongs to existing <strong>{existingMatch.role}</strong> account and cannot be assigned as multi-branch Faculty.
                </>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="fac-email" className="form-label">
                Institutional Email <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="fac-email"
                type="email"
                required
                placeholder="faculty@institute.edu"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (existingMatch) setExistingMatch(null);
                }}
                onBlur={(e) => void inspectEmailAvailability(e.target.value)}
                className="w-full"
              />
              {checkingExisting && (
                <p className="mt-1 text-[11px] text-[#64748B] dark:text-[#8294BC]">Checking existing directory…</p>
              )}
            </div>

            <div>
              <label htmlFor="fac-name" className="form-label">
                Full Name <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="fac-name"
                type="text"
                required
                placeholder="e.g. Prof. Rajesh Verma"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="fac-empid" className="form-label">Employee ID (Optional)</label>
              <input
                id="fac-empid"
                type="text"
                maxLength={40}
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                placeholder="e.g. EMP-1042"
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="fac-desig" className="form-label">Designation (Optional)</label>
              <input
                id="fac-desig"
                type="text"
                maxLength={80}
                value={designation}
                onChange={(e) => setDesignation(e.target.value)}
                placeholder="e.g. Assistant Professor, Lecturer"
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="fac-status" className="form-label">Account Status</label>
              <select
                id="fac-status"
                value={accountStatus}
                onChange={(e) => setAccountStatus(e.target.value as 'ACTIVE' | 'INACTIVE')}
                className="w-full"
              >
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>
            </div>
          </div>

          {/* Multi-Branch Assignment Checklist (Diploma & Degree) */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/75 p-4 dark:border-[#1E3266] dark:bg-[#0B122C]/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                  Branch Assignments ({selectedBranchIds.length} selected)
                </h3>
                <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                  Select all branches assigned to this faculty member.
                </p>
              </div>
              {selectedBranchIds.length > 1 && (
                <div className="w-full sm:w-64">
                  <label htmlFor="fac-primary-branch" className="form-label text-[11px]">
                    Primary Home Branch
                  </label>
                  <select
                    id="fac-primary-branch"
                    value={primaryBranchId}
                    onChange={(e) => setPrimaryBranchId(e.target.value)}
                    className="w-full text-xs"
                  >
                    {selectedBranchIds.map((bid) => {
                      const b = branches.find((br) => br.id === bid);
                      return b ? (
                        <option key={bid} value={bid}>
                          {b.academic_level} · {b.branch_name} ({b.branch_code})
                        </option>
                      ) : null;
                    })}
                  </select>
                </div>
              )}
            </div>

            {branches.length > 0 ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {([
                  { level: 'DIPLOMA' as const, title: 'Diploma Branches', list: diplomaBranches },
                  { level: 'DEGREE' as const, title: 'Degree Branches', list: degreeBranches },
                ]).map((group) => (
                  <div key={group.level} className="space-y-2 rounded-lg border border-slate-200 bg-white p-3 dark:border-[#1E3266] dark:bg-[#111B40]/60">
                    <div className="text-xs font-extrabold uppercase tracking-wider text-[#2563EB] dark:text-[#00E5FF]">
                      {group.title}
                    </div>
                    <div className="space-y-1.5">
                      {group.list.map((b) => {
                        const checked = selectedBranchIds.includes(b.id);
                        const wasAlreadyAssigned = Boolean(
                          isLinkingExistingFaculty && existingMatch?.assignedBranchIds.includes(b.id)
                        );
                        return (
                          <label
                            key={b.id}
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer transition ${
                              checked
                                ? 'border-[#2563EB] bg-[#EFF6FF] text-[#0B122C] dark:border-[#00E5FF]/60 dark:bg-[#172554] dark:text-white'
                                : 'border-slate-200 text-[#475569] hover:border-slate-300 dark:border-[#1E3266] dark:text-[#B8C7E8]'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2 font-semibold">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleBranchSelection(b.id)}
                              />
                              <span className="break-words">
                                {b.branch_name} <span className="font-mono text-[11px] opacity-75">({b.branch_code})</span>
                              </span>
                            </span>
                            <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide">
                              {wasAlreadyAssigned ? 'Already Assigned' : checked ? 'Assigned' : 'Not Assigned'}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div>
                <label htmlFor="fac-branch" className="form-label">Department Name</label>
                <input
                  id="fac-branch"
                  type="text"
                  value={legacyDepartment}
                  onChange={(e) => setLegacyDepartment(e.target.value)}
                  placeholder="Department Name"
                  className="w-full"
                />
              </div>
            )}
          </div>

          {!isEditing && !isLinkingExistingFaculty && (
            <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-[#1E3266] dark:bg-[#0B122C]/60 sm:grid-cols-2">
              <div>
                <label htmlFor="fac-pw" className="form-label">
                  Initial Login Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                </label>
                <div className="relative">
                  <input
                    id="fac-pw"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    maxLength={128}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 strong characters"
                    className="w-full !pr-12"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#475569] hover:bg-[#EFF6FF] dark:text-[#B8C7E8] dark:hover:bg-[#172554]"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                  </button>
                </div>
                <PasswordStrengthMeter password={password} email={email} />
              </div>

              <div>
                <label htmlFor="fac-pw-confirm" className="form-label">
                  Confirm Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                </label>
                <input
                  id="fac-pw-confirm"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  maxLength={128}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter initial password"
                  className="w-full"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => navigate('/admin/faculty')}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              Cancel
            </button>
            <button type="submit" disabled={saving || Boolean(existingMatch?.exists && !existingMatch.isFaculty)} className="btn-fintech text-xs sm:text-sm">
              <GraduationCap className="h-4 w-4" aria-hidden="true" />
              <span>
                {saving
                  ? 'Saving…'
                  : isEditing
                    ? 'Update Faculty & Branches'
                    : isLinkingExistingFaculty
                      ? 'Assign Branches to Faculty'
                      : 'Save Faculty'}
              </span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
