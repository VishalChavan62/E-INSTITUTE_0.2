// src/pages/admin/FacultyPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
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
import { provisionHodStaffAccount } from '../../lib/staffProvisioning';
import { StatCard } from '../../components/ui/DashboardCard';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import {
  AcademicLevel,
  AdminFacultyRow,
  AdminSubjectAllocationRow,
  BranchRow,
  fetchAllPages,
  fetchBranchesSafe,
  fetchFacultySafe,
  fetchProfilesSafe,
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
  const [allocations, setAllocations] = useState<AdminSubjectAllocationRow[]>([]);
  const [profileStatusByEmail, setProfileStatusByEmail] = useState<Map<string, string>>(new Map());
  const [profileRoleByEmail, setProfileRoleByEmail] = useState<Map<string, string>>(new Map());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<AdminFacultyRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [passwordResetTarget, setPasswordResetTarget] = useState<PasswordResetTarget | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, fRes, saRes, pRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchFacultySafe(),
      fetchActiveSubjectAllocationsSafe({ includeFaculty: false }),
      fetchProfilesSafe(),
    ]);

    const firstErr =
      bRes.error ||
      fRes.error ||
      saRes.error;
    if (firstErr) setError(firstErr);

    setBranches(bRes.data);
    setFaculty(fRes.data);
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

  const { branchRows, unassignedFaculty, facultyBranchMap } = useMemo(() => {
    const facMap = new Map<string, BranchRow | null>();
    const countsByBranchId = new Map<string, { total: number; active: number }>();

    faculty.forEach((f) => {
      const matched = resolveRecordBranch(
        { branch_id: f.branch_id, academic_level: f.academic_level, branchName: f.department },
        branches
      );
      facMap.set(f.id, matched);
      if (matched) {
        const cur = countsByBranchId.get(matched.id) ?? { total: 0, active: 0 };
        cur.total += 1;
        const profStatus = profileStatusByEmail.get(normKey(f.email));
        const effectiveActive = f.account_status !== 'INACTIVE' && profStatus !== 'DISABLED';
        if (effectiveActive) cur.active += 1;
        countsByBranchId.set(matched.id, cur);
      }
    });

    const unassigned = faculty.filter((f) => facMap.get(f.id) === null);
    const rows = branches
      .filter((b) => levelFilter === 'ALL' || b.academic_level === levelFilter)
      .map((branch) => {
        const c = countsByBranchId.get(branch.id) ?? { total: 0, active: 0 };
        return { branch, total: c.total, active: c.active };
      });

    return { branchRows: rows, unassignedFaculty: unassigned, facultyBranchMap: facMap };
  }, [faculty, branches, levelFilter, profileStatusByEmail]);

  const activeBranchTitle = useMemo(() => {
    if (!selectedBranchId) return 'Complete Institute Faculty Roster';
    if (selectedBranchId === 'UNASSIGNED') return 'Untagged / Shared-Branch Faculty';
    const b = branches.find((br) => br.id === selectedBranchId);
    return b ? `${b.academic_level} · ${b.branch_name} (${b.branch_code}) Faculty` : 'Branch Faculty';
  }, [selectedBranchId, branches]);

  const displayedFaculty = useMemo(() => {
    return faculty.filter((f) => {
      const matched = facultyBranchMap.get(f.id) ?? null;
      if (selectedBranchId === 'UNASSIGNED') {
        if (matched !== null) return false;
      } else if (selectedBranchId) {
        if (matched?.id !== selectedBranchId) return false;
      } else if (levelFilter !== 'ALL') {
        if (matched?.academic_level !== levelFilter && f.academic_level !== levelFilter) return false;
      }

      if (searchTerm.trim()) {
        const q = searchTerm.trim().toLowerCase();
        const subjList = Array.from(subjectsByFacultyId.get(f.id) ?? []).join(' ').toLowerCase();
        const hit =
          f.name.toLowerCase().includes(q) ||
          f.email.toLowerCase().includes(q) ||
          (f.employee_id ?? '').toLowerCase().includes(q) ||
          (f.department ?? '').toLowerCase().includes(q) ||
          (f.designation ?? '').toLowerCase().includes(q) ||
          subjList.includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [faculty, facultyBranchMap, selectedBranchId, levelFilter, searchTerm, subjectsByFacultyId]);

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
    setDeleting(false);
    const deletedName = deleteTarget.name;
    setDeleteTarget(null);
    setSuccess(`Removed faculty profile "${deletedName}".`);
    await loadData();
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const diplomaFacCount = faculty.filter((f) => facultyBranchMap.get(f.id)?.academic_level === 'DIPLOMA').length;
  const degreeFacCount = faculty.filter((f) => facultyBranchMap.get(f.id)?.academic_level === 'DEGREE').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Branch-Wise Faculty Management"
        subtitle="Accurate deduplicated faculty counts across Diploma & Degree branches with subject allocation breakdown."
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
        <StatCard label="Untagged / Shared Level" value={unassignedFaculty.length} accent="amber" icon={GraduationCap} />
      </div>

      {/* Branch-Wise Faculty Count Table */}
      <section className="card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
          <div>
            <h2 className="section-title">Faculty Count by Academic Level &amp; Branch</h2>
            <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
              Select any branch row below to inspect its dedicated faculty details and subject load.
            </p>
          </div>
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
                    <td className="font-bold">Legacy / Shared Name (Needs Diploma or Degree Tag)</td>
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
              const matchedBranch = facultyBranchMap.get(f.id);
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
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                    <span>{matchedBranch?.branch_name ?? f.department ?? '—'} ({matchedBranch?.academic_level ?? f.academic_level ?? 'Unassigned'})</span>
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
                          branchLabel: matchedBranch
                            ? `${matchedBranch.academic_level} · ${matchedBranch.branch_name} (${matchedBranch.branch_code})`
                            : f.department ?? 'Unassigned',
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
                  const matchedBranch = facultyBranchMap.get(f.id);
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
                        <div className="font-medium">{matchedBranch?.branch_name ?? f.department ?? '—'}</div>
                        <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">
                          {matchedBranch?.academic_level ?? f.academic_level ?? 'Unassigned Level'}
                        </div>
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
                                branchLabel: matchedBranch
                                  ? `${matchedBranch.academic_level} · ${matchedBranch.branch_name} (${matchedBranch.branch_code})`
                                  : f.department ?? 'Unassigned',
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
  const [employeeId, setEmployeeId] = useState('');
  const [designation, setDesignation] = useState('');
  const [academicLevel, setAcademicLevel] = useState<AcademicLevel>('DIPLOMA');
  const [branchId, setBranchId] = useState('');
  const [legacyDepartment, setLegacyDepartment] = useState('');
  const [accountStatus, setAccountStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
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

      const bRes = await fetchBranchesSafe();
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
        setEmployeeId(row.employee_id ?? '');
        setDesignation(row.designation ?? '');
        setLegacyDepartment(row.department ?? '');
        setAccountStatus(row.account_status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE');

        const matched = resolveRecordBranch(
          { branch_id: row.branch_id, academic_level: row.academic_level, branchName: row.department },
          bRes.data
        );
        if (matched) {
          setAcademicLevel(matched.academic_level);
          setBranchId(matched.id);
        } else if (row.academic_level) {
          setAcademicLevel(row.academic_level);
        }
      }
      setLoading(false);
    };
    loadInit();
  }, [id, role]);

  const branchesForLevel = useMemo(
    () =>
      branches.filter(
        (b) => b.academic_level === academicLevel && (b.status === 'ACTIVE' || b.id === branchId)
      ),
    [branches, academicLevel, branchId]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || loadFailed) return;
    setError(null);

    const nameCheck = validatePersonName(name, 'Faculty name');
    if (!nameCheck.valid) {
      setError(nameCheck.error || 'Invalid faculty name.');
      return;
    }

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      setError(emailCheck.error || 'Invalid email address.');
      return;
    }

    const selectedBranch = branches.find((b) => b.id === branchId) ?? null;
    const deptName = selectedBranch?.branch_name ?? (sanitizeText(legacyDepartment, 80) || null);

    if (!isEditing) {
      if (!deptName) {
        setError('Please select a branch or enter a department name.');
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

      setSaving(true);
      const provRes = await provisionHodStaffAccount({
        name: nameCheck.value,
        email: emailCheck.value,
        password,
        staffRole: 'FACULTY',
        department: deptName,
        branchId: selectedBranch?.id ?? null,
        academicLevel: selectedBranch?.academic_level ?? academicLevel,
      });

      if (!provRes.ok) {
        if (provRes.clearPasswords) {
          setPassword('');
          setConfirmPassword('');
        }
        setSaving(false);
        setError(provRes.error || 'Unable to provision faculty login and profile.');
        return;
      }

      if (provRes.userId) {
        const cleanEmpId = sanitizeText(employeeId, 40) || null;
        const cleanDesig = sanitizeText(designation, 80) || null;
        await mutateWithOptionalFields(
          { account_status: accountStatus },
          { employee_id: cleanEmpId, designation: cleanDesig },
          async (patch) => await supabase.from('faculty').update(patch).eq('id', provRes.userId!)
        );
        if (accountStatus === 'INACTIVE') {
          await supabase.from('profiles').update({ account_status: 'DISABLED' }).eq('id', provRes.userId);
        }
      }

      setPassword('');
      setConfirmPassword('');
      setSaving(false);
      navigate('/admin/faculty');
      return;
    }

    setSaving(true);
    const fullPayload = {
      name: nameCheck.value,
      email: emailCheck.value,
      employee_id: sanitizeText(employeeId, 40) || null,
      designation: sanitizeText(designation, 80) || null,
      department: deptName,
      academic_level: selectedBranch?.academic_level ?? academicLevel,
      branch_id: selectedBranch?.id ?? null,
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
      setSaving(false);
      setError(sanitizeErrorMessage(saveRes.error, 'Unable to save faculty record.'));
      return;
    }

    await supabase
      .from('profiles')
      .update({
        email: emailCheck.value,
        account_status: accountStatus === 'ACTIVE' ? 'ACTIVE' : 'DISABLED',
      })
      .eq('id', id!);

    setSaving(false);
    navigate('/admin/faculty');
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title={isEditing ? 'Edit Faculty Member' : 'Add Faculty Member'}
        subtitle="Assign Diploma or Degree wing, branch, employee ID, and status cleanly."
        backTo="/admin/faculty"
        backLabel="Back to Faculty"
      />

      {error && <div role="alert" className="alert-error max-w-2xl">{error}</div>}

      {loading ? (
        <div className="max-w-2xl">
          <LoadingSkeleton rows={4} />
        </div>
      ) : loadFailed ? (
        <div role="alert" className="alert-error max-w-2xl">
          {error || 'Unable to load faculty profile.'}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="card-fintech max-w-2xl space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
                onChange={(e) => setEmail(e.target.value)}
                className="w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="fac-level" className="form-label">Academic Level</label>
              <select
                id="fac-level"
                value={academicLevel}
                onChange={(e) => {
                  setAcademicLevel(e.target.value as AcademicLevel);
                  setBranchId('');
                }}
                className="w-full"
              >
                <option value="DIPLOMA">Diploma</option>
                <option value="DEGREE">Degree</option>
              </select>
            </div>

            <div>
              <label htmlFor="fac-branch" className="form-label">
                Branch {branchesForLevel.length > 0 && <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>}
              </label>
              {branchesForLevel.length > 0 ? (
                <select id="fac-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} className="w-full" required>
                  <option value="">Select Branch</option>
                  {branchesForLevel.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.branch_name} ({b.branch_code})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="fac-branch"
                  type="text"
                  value={legacyDepartment}
                  onChange={(e) => setLegacyDepartment(e.target.value)}
                  placeholder="Department Name"
                  className="w-full"
                />
              )}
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

          {!isEditing && (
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
                    className="w-full pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="btn-inline-action absolute right-1.5 top-1/2 -translate-y-1/2 p-1"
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
            <button type="submit" disabled={saving} className="btn-fintech text-xs sm:text-sm">
              <GraduationCap className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Saving…' : isEditing ? 'Update Faculty' : 'Save Faculty'}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
