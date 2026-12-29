// src/pages/hod/HodFacultyPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import {
  GraduationCap,
  FlaskConical,
  Search,
  Eye,
  EyeOff,
  UserCheck,
  Plus,
  Trash2,
  Edit2,
  CheckCircle,
  KeyRound,
  History,
} from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import {
  HodExistingFacultyCheck,
  hodInspectOrAssignExistingFaculty,
  provisionHodStaffAccount,
} from '../../lib/staffProvisioning';
import {
  fetchPasswordResetAuditLogs,
  PasswordResetAuditRow,
  PasswordResetTarget,
} from '../../lib/passwordManagement';
import {
  fetchHodBranchFaculty,
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
  mutateWithOptionalScope,
  resolveHodTargetBranch,
} from '../../lib/hodHelpers';
import { fetchActiveSubjectAllocationsSafe } from '../../lib/subjectHelpers';
import { invalidateCurrentFacultyContextCache } from '../../lib/facultyHelpers';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import PasswordStrengthMeter from '../../components/common/PasswordStrengthMeter';
import PasswordResetModal from '../../components/common/PasswordResetModal';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import {
  isValidUuid,
  sanitizeErrorMessage,
  sanitizeText,
  validateEmail,
  validateMobile,
  validatePersonName,
  validateStrongPassword,
} from '../../lib/security';
import {
  BranchRow,
  fetchAllPages,
  fetchBranchesSafe,
  formatDateTimeShort,
  isMissingColumnError,
  isRpcMissingError,
} from '../../lib/adminHelpers';

export type StaffRole = 'FACULTY' | 'LAB_ASSISTANT';

export interface StaffRow {
  id: string;
  name: string;
  email: string;
  department: string | null;
  branch_id?: string | null;
  role: StaffRole;
  account_status?: string | null;
  mobile?: string;
  created_at?: string;
  isMultiBranchSecondary?: boolean;
}

/* ─── List ─────────────────────────────────────────────────────────── */
export const HodFacultyList: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [rows, setRows] = useState<StaffRow[]>([]);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 180);
  const [filterRole, setFilterRole] = useState<'ALL' | 'FACULTY' | 'LAB_ASSISTANT'>('ALL');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<StaffRow | null>(null);
  const [removeBranchOptions, setRemoveBranchOptions] = useState<BranchRow[]>([]);
  const [removeBranchId, setRemoveBranchId] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [passwordResetTarget, setPasswordResetTarget] = useState<PasswordResetTarget | null>(null);
  const [resetAuditLogs, setResetAuditLogs] = useState<PasswordResetAuditRow[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const bRes = await fetchBranchesSafe();
    const branchList: BranchRow[] = bRes.data;
    setBranches(branchList);
    const scope = await getCurrentHodScope(branchList);
    setHodScope(scope);

    if (scope.invalid) {
      setError(scope.error || 'HOD branch assignment is missing.');
      setRows([]);
      setLoading(false);
      return;
    }

    const fetchScopedProfiles = async () => {
      let r = await fetchAllPages<any>((from, to) =>
        supabase.from('profiles').select('id,email,role,account_status,created_at').order('email').order('id').range(from, to)
      );
      if (r.error && isMissingColumnError(r.error)) {
        r = await fetchAllPages<any>((from, to) =>
          supabase.from('profiles').select('id,email,role,created_at').order('email').order('id').range(from, to)
        );
      }
      return r;
    };

    const [branchFacRes, profRes] = await Promise.all([
      fetchHodBranchFaculty(scope, branchList),
      fetchScopedProfiles(),
    ]);

    if (branchFacRes.error) {
      setError(branchFacRes.error);
      setLoading(false);
      return;
    }

    const scopedFaculty = branchFacRes.faculty;
    const assignedOtherDeptIds = new Set<string>();
    const assignedOtherDeptEmails = new Set<string>();
    branchFacRes.allFaculty.forEach((row) => {
      const hasAssignment = Boolean(row.department?.trim() || row.branch_id || row.academic_level);
      if (hasAssignment && !matchesHodRecordScope(row, scope, branchList)) {
        assignedOtherDeptIds.add(row.id);
        if (row.email) assignedOtherDeptEmails.add(row.email.trim().toLowerCase());
      }
    });

    const profMapById = new Map<string, any>();
    const profMapByEmail = new Map<string, any>();

    (profRes.data ?? []).forEach((p: any) => {
      if (p.id) profMapById.set(p.id, p);
      if (p.email) profMapByEmail.set(p.email.toLowerCase(), p);
    });

    const mergedList: StaffRow[] = [];
    const seenIds = new Set<string>();

    // Map faculty rows (primary + multi-branch secondary) with their role from profiles
    scopedFaculty.forEach((f) => {
      seenIds.add(f.id);
      const prof = profMapById.get(f.id) || profMapByEmail.get(f.email?.toLowerCase());
      const roleVal: StaffRole =
        prof?.role === 'LAB_ASSISTANT' ? 'LAB_ASSISTANT' : 'FACULTY';

      const mergedStatus = ['DISABLED', 'INACTIVE'].includes(
        String(f.account_status ?? prof?.account_status ?? 'ACTIVE').trim().toUpperCase()
      )
        ? String(f.account_status || prof?.account_status || 'INACTIVE').toUpperCase()
        : 'ACTIVE';

      const isPrimaryInScope = matchesHodRecordScope(f, scope, branchList);

      mergedList.push({
        id: f.id,
        name: f.name || 'Unnamed',
        email: f.email,
        department: isPrimaryInScope ? f.department : scope.branchName,
        branch_id: isPrimaryInScope ? (f.branch_id ?? null) : null,
        role: roleVal,
        account_status: mergedStatus,
        created_at: f.created_at ?? undefined,
        isMultiBranchSecondary: !isPrimaryInScope,
      });
    });

    // Include only truly unassigned Lab Assistants (never pull staff already mapped to another department)
    (profRes.data ?? []).forEach((p: any) => {
      const pEmail = p.email?.trim().toLowerCase() ?? '';
      if (
        p.role === 'LAB_ASSISTANT' &&
        !seenIds.has(p.id) &&
        !assignedOtherDeptIds.has(p.id) &&
        (!pEmail || !assignedOtherDeptEmails.has(pEmail)) &&
        !mergedList.some((m) => m.email?.toLowerCase() === pEmail)
      ) {
        mergedList.push({
          id: p.id,
          name: p.email?.split('@')[0] || 'Lab Assistant',
          email: p.email,
          department: null,
          role: 'LAB_ASSISTANT',
          created_at: p.created_at,
        });
      }
    });

    setRows(mergedList);
    const auditRes = await fetchPasswordResetAuditLogs(10);
    if (!auditRes.error) {
      setResetAuditLogs(auditRes.data);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadData();
  }, [role, loadData]);

  // Safe delete with dependency checking
  const handleDelete = async (staff: StaffRow) => {
    setDeletingId(staff.id);
    setError(null);

    try {
      if (staff.role === 'LAB_ASSISTANT') {
        // Check if assigned to any laboratory
        const { data: allocs, error: allocErr } = await supabase
          .from('lab_assistant_allocations')
          .select('id,lab:lab_id(name)')
          .eq('lab_assistant_id', staff.id);

        if (allocErr) {
          setError(sanitizeErrorMessage(allocErr, 'Unable to verify lab assignments.'));
          setDeletingId(null);
          return;
        }

        if (allocs && allocs.length > 0) {
          const labNames = allocs.map((a: any) => a.lab?.name || 'Lab').join(', ');
          setError(
            `Cannot delete Lab Assistant "${staff.name}": assigned to ${allocs.length} laboratory (${labNames}). Unassign them first under Lab Assistant Allocation.`
          );
          setDeletingId(null);
          return;
        }
      } else {
        // Check if faculty has active teaching allocations in THIS branch
        const [subAllocs, clsAllocs] = await Promise.all([
          fetchActiveSubjectAllocationsSafe({ facultyId: staff.id, includeFaculty: false }),
          supabase.from('class_allocations').select('id,class_name,branch,branch_id,academic_level').eq('faculty_id', staff.id),
        ]);

        const branchSub = hodScope
          ? subAllocs.data.filter((sa) => matchesHodRecordScope(sa, hodScope, branches))
          : subAllocs.data;
        const branchCls = hodScope
          ? (clsAllocs.data ?? []).filter((ca: any) => matchesHodRecordScope(ca, hodScope, branches))
          : (clsAllocs.data ?? []);

        const hasSub = branchSub.length > 0;
        const hasCls = branchCls.length > 0;

        if (hasSub || hasCls) {
          setError(
            `Cannot remove Faculty "${staff.name}": currently allocated to active subjects or classes in your branch. Remove branch allocations first.`
          );
          setDeletingId(null);
          return;
        }
      }

      setDeletingId(null);
      setDeleteError(null);
      if (hodScope?.isGroupHod) {
        const groupBranches = hodScope.assignedBranches ?? [];
        const groupBranchIds = new Set(groupBranches.map((b) => b.id));
        const fbRes = await supabase
          .from('faculty_branches')
          .select('branch_id,status')
          .eq('faculty_id', staff.id);
        if (fbRes.error) {
          setError(sanitizeErrorMessage(fbRes.error, 'Unable to verify faculty branch assignments.'));
          setDeletingId(null);
          return;
        }
        const matchingIds = new Set<string>(
          (fbRes.data ?? [])
            .filter((r: any) => String(r.status ?? 'ACTIVE').toUpperCase() === 'ACTIVE' && groupBranchIds.has(r.branch_id))
            .map((r: any) => String(r.branch_id))
        );
        if (staff.branch_id && groupBranchIds.has(staff.branch_id)) matchingIds.add(staff.branch_id);
        const opts = groupBranches.filter((b) => matchingIds.has(b.id));
        setRemoveBranchOptions(opts);
        setRemoveBranchId(opts.length === 1 ? opts[0].id : (staff.branch_id && matchingIds.has(staff.branch_id) ? staff.branch_id : ''));
      } else {
        setRemoveBranchOptions([]);
        setRemoveBranchId(hodScope?.branchId ?? staff.branch_id ?? '');
      }
      setDeleteTarget(staff);
    } catch (err: any) {
      setError(sanitizeErrorMessage(err, 'Failed to verify dependencies before deletion.'));
      setDeletingId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeletingId(deleteTarget.id);
    setDeleteError(null);
    try {
      const targetBranchId = hodScope?.isGroupHod
        ? (removeBranchId || deleteTarget.branch_id || null)
        : (hodScope?.branchId ?? deleteTarget.branch_id ?? null);
      if (hodScope?.isGroupHod && !targetBranchId) {
        throw new Error('Select the specific DESH branch to unassign this faculty member from.');
      }
      const rpcPayload: Record<string, unknown> = { p_faculty_id: deleteTarget.id };
      if (targetBranchId) rpcPayload.p_target_branch_id = targetBranchId;

      const { data: rpcRes, error: rpcErr } = await supabase.rpc('hod_remove_faculty_from_my_branch', rpcPayload);
      if (!rpcErr) {
        invalidateCurrentFacultyContextCache();
        const mode = (rpcRes as { mode?: string } | null)?.mode;
        setSuccessMsg(
          mode === 'unassigned_branch' || mode === 'unassigned_last_branch'
            ? `"${deleteTarget.name}" unassigned from this branch. Their account and other branch assignments remain intact.`
            : mode === 'already_removed'
              ? `"${deleteTarget.name}" was already removed from this branch.`
              : `${deleteTarget.name} unassigned successfully.`
        );
        setDeleteTarget(null);
        setRemoveBranchOptions([]);
        setRemoveBranchId('');
        loadData();
        return;
      }

      if (isRpcMissingError(rpcErr, 'hod_remove_faculty_from_my_branch')) {
        throw new Error('Safe branch-only removal service (Migration 048/049) is not deployed. Removal cancelled to protect multi-branch faculty accounts.');
      }
      throw rpcErr;
    } catch (err: any) {
      setDeleteError(sanitizeErrorMessage(err, 'Failed to remove faculty from branch.'));
    } finally {
      setDeletingId(null);
    }
  };

  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      const matchesRole =
        filterRole === 'ALL' || r.role === filterRole;

      const q = debouncedSearchTerm.trim().toLowerCase();
      const matchesSearch =
        !q ||
        r.name.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        (r.department && r.department.toLowerCase().includes(q));

      return matchesRole && matchesSearch;
    });
  }, [rows, filterRole, debouncedSearchTerm]);

  const facultyCount = useMemo(() => rows.filter((r) => r.role === 'FACULTY').length, [rows]);
  const labAssistCount = useMemo(() => rows.filter((r) => r.role === 'LAB_ASSISTANT').length, [rows]);

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Faculty & Staff Management"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : 'Department assignment required'
        }
        backTo="/hod"
        backLabel="Back to Dashboard"
        actions={
          !hodScope?.invalid ? (
            <Link to="/hod/faculty/create" className="btn-fintech text-xs sm:text-sm">
              <Plus className="h-4 w-4" /> Add Staff
            </Link>
          ) : undefined
        }
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {successMsg && <p role="status" className="alert-success">{successMsg}</p>}

      {/* Tabs & Search Filter */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-[#CBD5E1] dark:border-[#1E3A8A] pb-3.5">
        <div role="tablist" aria-label="Filter staff by role" className="flex flex-wrap gap-2">
          <button
            type="button"
            role="tab"
            aria-selected={filterRole === 'ALL'}
            onClick={() => setFilterRole('ALL')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition ${filterRole === 'ALL'
              ? 'bg-[#2563EB] text-white'
              : 'text-[#1D4ED8] hover:bg-[#EFF6FF] bg-white border border-[#CBD5E1] dark:text-[#00E5FF] dark:hover:bg-[#172554] dark:bg-[#111B40] dark:border-[#1E3A8A]'
              }`}
          >
            All Staff ({rows.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filterRole === 'FACULTY'}
            onClick={() => setFilterRole('FACULTY')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition inline-flex items-center gap-1.5 ${filterRole === 'FACULTY'
              ? 'bg-[#2563EB] text-white'
              : 'text-[#1D4ED8] hover:bg-[#EFF6FF] bg-white border border-[#CBD5E1] dark:text-[#00E5FF] dark:hover:bg-[#172554] dark:bg-[#111B40] dark:border-[#1E3A8A]'
              }`}
          >
            <GraduationCap className="h-3.5 w-3.5" />
            Lecturers / Faculty ({facultyCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filterRole === 'LAB_ASSISTANT'}
            onClick={() => setFilterRole('LAB_ASSISTANT')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition inline-flex items-center gap-1.5 ${filterRole === 'LAB_ASSISTANT'
              ? 'bg-[#2563EB] text-white'
              : 'text-[#1D4ED8] hover:bg-[#EFF6FF] bg-white border border-[#CBD5E1] dark:text-[#00E5FF] dark:hover:bg-[#172554] dark:bg-[#111B40] dark:border-[#1E3A8A]'
              }`}
          >
            <FlaskConical className="h-3.5 w-3.5" />
            Lab Assistants ({labAssistCount})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#64748B] dark:text-[#00E5FF]" />
          <input
            type="search"
            aria-label="Search staff by name or email"
            placeholder="Search by name, email..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full !pl-9"
          />
        </div>
      </div>

      {/* List Table */}
      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filteredRows.length === 0 ? (
        <EmptyState
          icon={GraduationCap}
          title="No staff records found"
          message={`No staff members match the current filter${hodScope && !hodScope.invalid ? ` in branch "${formatHodScopeLabel(hodScope)}"` : ''}.`}
          action={
            <Link to="/hod/faculty/create" className="btn-fintech text-xs">
              <Plus className="h-3.5 w-3.5" /> Add Staff Member
            </Link>
          }
        />
      ) : (
        <>
          <div className="md:hidden space-y-3" aria-label="Faculty and staff mobile list">
            {filteredRows.map((staff) => {
              const isInactive = ['DISABLED', 'INACTIVE'].includes(String(staff.account_status ?? 'ACTIVE').toUpperCase());
              return (
                <div key={staff.id} className="card-fintech !p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">{staff.name}</div>
                      <div className="text-xs text-[#475569] dark:text-[#B8C7E8] truncate">{staff.email}</div>
                    </div>
                    <span className={staff.role === 'LAB_ASSISTANT' ? 'badge-green shrink-0' : 'badge-amethyst shrink-0'}>
                      {staff.role === 'LAB_ASSISTANT' ? 'Lab Assistant' : 'Faculty'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-[#475569] dark:text-[#B8C7E8]">
                      {staff.department || '—'}{staff.isMultiBranchSecondary ? ' (Multi-Branch)' : ''} · ID: {staff.id.slice(0, 8)}
                    </span>
                    <span className={isInactive ? 'font-semibold text-rose-700 dark:text-rose-400' : 'font-semibold text-emerald-700 dark:text-emerald-400'}>
                      {isInactive ? (staff.account_status === 'DISABLED' ? 'Disabled' : 'Inactive') : 'Active'}
                    </span>
                  </div>
                  <div className="no-print flex flex-wrap gap-2 border-t border-[#E2E8F0] pt-2 dark:border-[#3B82F6]/20">
                    <Link
                      to={`/hod/faculty/edit/${staff.id}`}
                      className="btn-inline-action flex-1 text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                    >
                      <Edit2 className="h-3.5 w-3.5" aria-hidden="true" /> Edit
                    </Link>
                    <button
                      type="button"
                      onClick={() =>
                        setPasswordResetTarget({
                          id: staff.id,
                          userId: staff.id,
                          name: staff.name,
                          email: staff.email,
                          role: staff.role,
                          branchLabel:
                            hodScope && !hodScope.invalid
                              ? formatHodScopeLabel(hodScope)
                              : staff.department,
                        })
                      }
                      className="btn-inline-action flex-1 text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> Reset Password
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === staff.id}
                      onClick={() => handleDelete(staff)}
                      className="btn-inline-action flex-1 text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      {deletingId === staff.id ? 'Checking...' : 'Delete'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden md:block table-shell" role="region" aria-label="Faculty and staff records" tabIndex={0}>
            <table className="min-w-[760px]">
              <caption className="sr-only">Department faculty and lab assistants roster</caption>
              <thead>
                <tr>
                  <th scope="col">Staff Name</th>
                  <th scope="col">Email Address</th>
                  <th scope="col">Role</th>
                  <th scope="col">Department</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="no-print text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((staff) => (
                  <tr key={staff.id}>
                    <td className="font-medium text-[#0B122C] dark:text-[#F4F7FF]">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${staff.role === 'LAB_ASSISTANT'
                            ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-500/30'
                            : 'bg-[#EFF6FF] text-[#2563EB] ring-1 ring-[#93C5FD] dark:bg-[#172554] dark:text-[#00E5FF] dark:ring-[#1E3A8A]'
                            }`}
                        >
                          {staff.role === 'LAB_ASSISTANT' ? (
                            <FlaskConical className="h-4 w-4" />
                          ) : (
                            <GraduationCap className="h-4 w-4" />
                          )}
                        </span>
                        <div>
                          <div className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{staff.name}</div>
                          <div className="text-xs text-[#64748B] dark:text-[#8294BC]">ID: {staff.id.slice(0, 8)}</div>
                        </div>
                      </div>
                    </td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{staff.email}</td>
                    <td>
                      {staff.role === 'LAB_ASSISTANT' ? (
                        <span className="badge-green">
                          <FlaskConical className="h-3 w-3" /> Lab Assistant
                        </span>
                      ) : (
                        <span className="badge-amethyst">
                          <GraduationCap className="h-3 w-3" /> Lecturer / Faculty
                        </span>
                      )}
                    </td>
                    <td className="font-medium text-[#0B122C] dark:text-[#F4F7FF]">
                      {staff.department ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="badge-neutral">
                            {staff.department}
                          </span>
                          {staff.isMultiBranchSecondary && (
                            <span className="badge-amethyst text-[10px]">Multi-Branch</span>
                          )}
                        </div>
                      ) : (
                        <span className="text-[#64748B] dark:text-[#8294BC] text-xs">-</span>
                      )}
                    </td>
                    <td>
                      {['DISABLED', 'INACTIVE'].includes(String(staff.account_status ?? 'ACTIVE').toUpperCase()) ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-rose-700 dark:text-rose-400 font-semibold">
                          <span className="h-1.5 w-1.5 rounded-full bg-rose-500"></span>
                          {staff.account_status === 'DISABLED' ? 'Disabled' : 'Inactive'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400 font-semibold">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
                          Active
                        </span>
                      )}
                    </td>
                    <td className="no-print space-x-2 whitespace-nowrap text-right">
                      <Link
                        to={`/hod/faculty/edit/${staff.id}`}
                        className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        <Edit2 className="h-3.5 w-3.5" aria-hidden="true" /> Edit
                      </Link>
                      <button
                        type="button"
                        onClick={() =>
                          setPasswordResetTarget({
                            id: staff.id,
                            userId: staff.id,
                            name: staff.name,
                            email: staff.email,
                            role: staff.role,
                            branchLabel:
                              hodScope && !hodScope.invalid
                                ? formatHodScopeLabel(hodScope)
                                : staff.department,
                          })
                        }
                        className="btn-inline-action text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> Reset Password
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === staff.id}
                        onClick={() => handleDelete(staff)}
                        className="btn-inline-action text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {deletingId === staff.id ? 'Checking...' : 'Delete'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )
      }

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setRemoveBranchOptions([]);
          setRemoveBranchId('');
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title={deleteTarget?.isMultiBranchSecondary ? 'Unassign Faculty from Branch' : 'Delete Staff Member'}
        message={
          deleteTarget?.isMultiBranchSecondary
            ? `Unassign multi-branch Faculty "${deleteTarget?.name ?? ''}" (${deleteTarget?.email ?? ''}) from your branch? Their login and assignments in other branches will be preserved.`
            : `Remove ${deleteTarget?.role === 'LAB_ASSISTANT' ? 'Lab Assistant' : 'Faculty / Lecturer'} "${deleteTarget?.name ?? ''}" (${deleteTarget?.email ?? ''}) from your branch? If they serve other branches, only your branch assignment is removed.`
        }
        confirmLabel={deleteTarget?.isMultiBranchSecondary ? 'Unassign from Branch' : 'Remove Staff'}
        variant="danger"
        loading={!!deleteTarget && deletingId === deleteTarget.id}
        confirmDisabled={Boolean(hodScope?.isGroupHod && !removeBranchId && !deleteTarget?.branch_id)}
        error={deleteError}
      >
        {hodScope?.isGroupHod && removeBranchOptions.length > 0 && (
          <div>
            <label htmlFor="hod-remove-branch-select" className="form-label">
              Target DESH Branch to Unassign *
            </label>
            <select
              id="hod-remove-branch-select"
              value={removeBranchId}
              onChange={(e) => setRemoveBranchId(e.target.value)}
              className="w-full"
            >
              <option value="">Select branch…</option>
              {removeBranchOptions.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.academic_level} · {b.branch_name} ({b.branch_code})
                </option>
              ))}
            </select>
          </div>
        )}
      </ConfirmDialog>

      {
        resetAuditLogs.length > 0 && (
          <div className="no-print card-fintech space-y-3">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
              <h2 className="section-title !mb-0">Recent Branch Password Resets</h2>
            </div>
            <div className="table-shell" role="region" aria-label="Recent branch password resets" tabIndex={0}>
              <table className="min-w-[600px] text-xs">
                <caption className="sr-only">Recent password reset operations for this branch</caption>
                <thead>
                  <tr>
                    <th scope="col">Target Staff</th>
                    <th scope="col">Role</th>
                    <th scope="col">Initiated By</th>
                    <th scope="col">Status</th>
                    <th scope="col">Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {resetAuditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="font-mono">{log.target_email || '—'}</td>
                      <td>{log.target_role}</td>
                      <td className="font-mono text-[#475569] dark:text-[#B8C7E8]">{log.actor_email || log.actor_role}</td>
                      <td>
                        <span className={log.status === 'SUCCESS' ? 'badge-green' : 'badge-rose'}>
                          {log.status}
                        </span>
                      </td>
                      <td className="tabular-nums text-[#475569] dark:text-[#B8C7E8]">
                        {formatDateTimeShort(log.created_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      }

      <PasswordResetModal
        target={passwordResetTarget}
        onClose={() => setPasswordResetTarget(null)}
        onSuccess={async (target) => {
          setSuccessMsg(
            `Temporary password updated for ${target.role === 'LAB_ASSISTANT' ? 'Lab Assistant' : 'Faculty'} "${target.name}" (${target.email}). First-login password setup is required next.`
          );
          await loadData();
        }}
      />
    </div >
  );
};

/* ─── Form ─────────────────────────────────────────────────────────── */
export const HodFacultyForm: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();

  const [staffRole, setStaffRole] = useState<StaffRole>('FACULTY');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState('');

  const [loading, setLoading] = useState(false);
  const [checkingExisting, setCheckingExisting] = useState(false);
  const [existingFacultyCheck, setExistingFacultyCheck] = useState<HodExistingFacultyCheck | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const redirectTimerRef = useRef<number | null>(null);
  const submitLockRef = useRef(false);

  const inspectHodFacultyEmail = useCallback(
    async (rawEmail: string, roleOverride?: StaffRole): Promise<HodExistingFacultyCheck | null> => {
      const targetRole = roleOverride ?? staffRole;
      if (id || targetRole !== 'FACULTY') {
        setExistingFacultyCheck(null);
        return null;
      }
      const emailCheck = validateEmail(rawEmail);
      if (!emailCheck.valid) {
        setExistingFacultyCheck(null);
        return null;
      }
      setCheckingExisting(true);
      try {
        const targetBr = hodScope ? resolveHodTargetBranch(hodScope, selectedBranchId) : null;
        const res = await hodInspectOrAssignExistingFaculty(
          emailCheck.value,
          false,
          undefined,
          supabase,
          targetBr?.id ?? null
        );
        setExistingFacultyCheck(res);
        if (res.status === 'existing_available') {
          if (res.name && !name.trim()) setName(res.name);
        }
        return res;
      } finally {
        setCheckingExisting(false);
      }
    },
    [id, staffRole, name, hodScope, selectedBranchId]
  );

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== null) window.clearTimeout(redirectTimerRef.current);
    };
  }, []);

  useEffect(() => {
    getCurrentHodScope().then((scope) => {
      setHodScope(scope);
      if (scope.invalid) {
        setError(scope.error || 'Branch assignment missing for your HOD profile.');
      }
    });
  }, []);

  useEffect(() => {
    if (id) {
      if (!isValidUuid(id)) {
        setError('Invalid staff identifier.');
        return;
      }
      setLoading(true);
      Promise.all([
        supabase.from('faculty').select('name,email,department').eq('id', id).maybeSingle(),
        supabase.from('profiles').select('email,role').eq('id', id).maybeSingle(),
      ]).then(([facRes, profRes]) => {
        if (facRes.data) {
          setName(facRes.data.name ?? '');
          setEmail(facRes.data.email ?? '');
        } else if (profRes.data) {
          setEmail(profRes.data.email ?? '');
          setName(profRes.data.email?.split('@')[0] ?? '');
        }

        if (profRes.data?.role === 'LAB_ASSISTANT') {
          setStaffRole('LAB_ASSISTANT');
        } else {
          setStaffRole('FACULTY');
        }

        setLoading(false);
      });
    }
  }, [id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || loading || redirecting) return;
    setError(null);
    setSuccessMsg(null);

    if (id && !isValidUuid(id)) {
      setError('Invalid staff identifier.');
      return;
    }

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      setError(emailCheck.error || 'Valid institutional email is required.');
      return;
    }

    if (!hodScope || hodScope.invalid || (!hodScope.branchName && !hodScope.isGroupHod)) {
      setError(hodScope?.error || 'Your HOD account has no valid branch assignment. Contact Admin.');
      return;
    }

    const targetBranch = resolveHodTargetBranch(hodScope, selectedBranchId);
    if (!id && !targetBranch) {
      setError('Please select one actual branch assigned to your DESH Group.');
      return;
    }

    let hodExisting =
      !id && staffRole === 'FACULTY'
        ? (existingFacultyCheck && existingFacultyCheck.exists ? existingFacultyCheck : await inspectHodFacultyEmail(emailCheck.value))
        : null;

    if (!id && staffRole === 'FACULTY') {
      if (hodExisting?.error) {
        setError(hodExisting.error);
        return;
      }
      if (hodExisting?.status === 'already_in_branch') {
        setError(hodExisting.message || 'Faculty already assigned to this branch.');
        return;
      }
      if (hodExisting?.status === 'role_conflict') {
        setError(hodExisting.message || 'Cannot reuse this email because it belongs to another institutional role.');
        return;
      }
    }

    const linkingExisting = Boolean(!id && staffRole === 'FACULTY' && hodExisting?.status === 'existing_available');
    const effectiveName = name.trim() || hodExisting?.name || '';
    const nameCheck = validatePersonName(effectiveName, 'Full Name');
    if (!nameCheck.valid) {
      setError(nameCheck.error || 'Valid full name is required.');
      return;
    }

    const mobileCheck = validateMobile(mobile, false);
    if (!id && !linkingExisting && !mobileCheck.valid) {
      setError(mobileCheck.error || 'Invalid mobile number.');
      return;
    }

    const deptVal = sanitizeText(targetBranch?.branch_name ?? hodScope.branchName ?? '', 100);
    const effectiveBranchId = targetBranch?.id ?? hodScope.branchId;
    const effectiveAcademicLevel = targetBranch?.academic_level ?? hodScope.academicLevel;

    if (!id && !linkingExisting) {
      const pwCheck = validateStrongPassword(password, emailCheck.value);
      if (!pwCheck.valid) {
        setError(pwCheck.error || 'Please enter a stronger initial password.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Confirm Password does not match Initial Login Password.');
        return;
      }
    }

    submitLockRef.current = true;
    setLoading(true);

    try {
      if (!id) {
        if (linkingExisting) {
          const assignedRes = await hodInspectOrAssignExistingFaculty(
            emailCheck.value,
            true,
            nameCheck.value,
            supabase,
            effectiveBranchId
          );

          if (assignedRes.error || assignedRes.status === 'role_conflict' || assignedRes.status === 'not_found') {
            setError(
              assignedRes.error ||
              assignedRes.message ||
              'Unable to link existing Faculty account to your branch.'
            );
            return;
          }

          if (assignedRes.status === 'already_in_branch') {
            setError(assignedRes.message || 'Faculty already assigned to this branch.');
            return;
          }

          if (assignedRes.status === 'assigned') {
            setPassword('');
            setConfirmPassword('');
            setRedirecting(true);
            setSuccessMsg(
              assignedRes.message ||
              `Linked existing Faculty "${nameCheck.value}" (${emailCheck.value}) to ${formatHodScopeLabel(hodScope)}. They can log in with their existing password.`
            );
          } else {
            // Unexpected fallback: invoke Edge Function which also supports linking existing Faculty
            const edgeFallbackRes = await provisionHodStaffAccount({
              name: nameCheck.value,
              email: emailCheck.value,
              password,
              staffRole,
              department: deptVal,
              branchId: effectiveBranchId,
              academicLevel: effectiveAcademicLevel,
              mobile: mobileCheck.value,
            });
            if (!edgeFallbackRes.ok) {
              setError(edgeFallbackRes.error || 'Unable to assign Faculty to your branch.');
              return;
            }
            setPassword('');
            setConfirmPassword('');
            setRedirecting(true);
            setSuccessMsg(
              `Assigned existing Faculty "${nameCheck.value}" (${emailCheck.value}) to ${formatHodScopeLabel(hodScope)}.`
            );
          }
        } else {
          // ── CREATE NEW STAFF ACCOUNT ────────────────────────────────────────
          const result = await provisionHodStaffAccount({
            name: nameCheck.value,
            email: emailCheck.value,
            password,
            staffRole,
            department: deptVal,
            branchId: effectiveBranchId,
            academicLevel: effectiveAcademicLevel,
            mobile: mobileCheck.value,
          });

          if (!result.ok) {
            if (result.clearPasswords) {
              setPassword('');
              setConfirmPassword('');
            }
            setError(result.error || 'Unable to create staff account.');
            return;
          }

          setPassword('');
          setConfirmPassword('');
          setRedirecting(true);
          setSuccessMsg(
            result.userId && staffRole === 'FACULTY' && result.method === 'rpc'
              ? `Assigned "${nameCheck.value}" (${emailCheck.value}) to ${formatHodScopeLabel(hodScope)}.`
              : `Successfully created ${staffRole === 'LAB_ASSISTANT' ? 'Lab Assistant' : 'Faculty'} account for "${nameCheck.value}". They can sign in immediately with "${emailCheck.value}" and the password you set.`
          );
        }
      } else {
        // ── UPDATE EXISTING STAFF (never overwrite real primary branch w/ DESH/NULL) ──
        const updatePayload: Record<string, unknown> = {
          id,
          name: nameCheck.value,
          email: emailCheck.value,
        };
        if (!hodScope.isGroupHod) {
          updatePayload.department = deptVal || null;
        } else if (targetBranch) {
          updatePayload.department = targetBranch.branch_name;
        }
        const facRes = await mutateWithOptionalScope(
          updatePayload,
          hodScope.isGroupHod && !targetBranch
            ? { branchId: undefined, academicLevel: undefined }
            : { branchId: effectiveBranchId, academicLevel: effectiveAcademicLevel },
          async (payload) =>
            await supabase.from('faculty').update(payload).eq('id', id)
        );
        const facUpdateErr = facRes.error;

        if (facUpdateErr) {
          setError(sanitizeErrorMessage(facUpdateErr, 'Failed to update staff record.'));
          return;
        }

        const { error: profUpdErr } = await supabase
          .from('profiles')
          .update({ role: staffRole })
          .eq('id', id);

        if (profUpdErr) {
          setError(sanitizeErrorMessage(profUpdErr, 'Profile updated, but failed to update staff role.'));
          return;
        }

        invalidateCurrentFacultyContextCache();
        setRedirecting(true);
        setSuccessMsg('Staff member details updated successfully.');
      }

      if (redirectTimerRef.current !== null) window.clearTimeout(redirectTimerRef.current);
      redirectTimerRef.current = window.setTimeout(() => {
        navigate('/hod/faculty');
      }, 1200);
    } catch (err: unknown) {
      setError(sanitizeErrorMessage(err, 'An unexpected error occurred while saving.'));
    } finally {
      submitLockRef.current = false;
      setLoading(false);
    }
  };

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  const isLinkingExistingFaculty = Boolean(
    !id && staffRole === 'FACULTY' && existingFacultyCheck?.status === 'existing_available'
  );
  const isBlockedExistingEmail = Boolean(
    !id &&
    staffRole === 'FACULTY' &&
    (existingFacultyCheck?.status === 'already_in_branch' ||
      existingFacultyCheck?.status === 'role_conflict')
  );

  return (
    <div className="space-y-6 max-w-2xl">
      <PageHeader
        title={id ? 'Edit Staff Member' : isLinkingExistingFaculty ? 'Assign Faculty to Branch' : 'Add Faculty / Staff'}
        backTo="/hod/faculty"
        backLabel="Back to Staff List"
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {successMsg && (
        <div role="status" className="alert-success flex items-center gap-2">
          <CheckCircle className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>{successMsg}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="card-fintech space-y-5">
        {/* Role Selection */}
        <div>
          <span className="form-label mb-2">
            Select Staff Role *
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Lecturer / Faculty */}
            <button
              type="button"
              onClick={() => {
                setStaffRole('FACULTY');
                setError(null);
                if (email.trim()) void inspectHodFacultyEmail(email, 'FACULTY');
              }}
              aria-pressed={staffRole === 'FACULTY'}
              className={`p-4 rounded-xl border text-left transition flex flex-col justify-between ${staffRole === 'FACULTY'
                ? 'border-[#2563EB] bg-[#EFF6FF] ring-2 ring-[#2563EB]/20 dark:border-[#00E5FF] dark:bg-[#172554]'
                : 'border-[#CBD5E1] bg-white hover:border-[#93C5FD] dark:border-[#1E3A8A] dark:bg-[#111B40] dark:hover:border-[#00E5FF]/50'
                }`}
            >
              <div className="flex items-center justify-between w-full">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#2563EB]/10 text-[#2563EB] dark:bg-[#2979FF]/20 dark:text-[#00E5FF]">
                  <GraduationCap className="h-4 w-4" />
                </span>
                {staffRole === 'FACULTY' && (
                  <span className="h-2.5 w-2.5 rounded-full bg-[#2563EB] dark:bg-[#00E5FF]"></span>
                )}
              </div>
              <div className="mt-3">
                <div className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">Lecturer / Faculty</div>
              </div>
            </button>

            {/* Lab Assistant */}
            <button
              type="button"
              onClick={() => {
                setStaffRole('LAB_ASSISTANT');
                setExistingFacultyCheck(null);
                setError(null);
              }}
              aria-pressed={staffRole === 'LAB_ASSISTANT'}
              className={`p-4 rounded-xl border text-left transition flex flex-col justify-between ${staffRole === 'LAB_ASSISTANT'
                ? 'border-emerald-600 bg-emerald-50 ring-2 ring-emerald-500/20 dark:border-emerald-400 dark:bg-emerald-950/35'
                : 'border-[#CBD5E1] bg-white hover:border-[#93C5FD] dark:border-[#1E3A8A] dark:bg-[#111B40] dark:hover:border-[#00E5FF]/50'
                }`}
            >
              <div className="flex items-center justify-between w-full">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <FlaskConical className="h-4 w-4" />
                </span>
                {staffRole === 'LAB_ASSISTANT' && (
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-500"></span>
                )}
              </div>
              <div className="mt-3">
                <div className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">Lab Assistant</div>
              </div>
            </button>
          </div>
        </div>

        {/* Full Name */}
        <div>
          <label htmlFor="hod-staff-name" className="form-label">
            Full Name *
          </label>
          <input
            id="hod-staff-name"
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={staffRole === 'LAB_ASSISTANT' ? 'e.g. Suresh Patil' : 'e.g. Prof. Amit Sharma'}
            className="w-full"
          />
        </div>

        {/* Email */}
        <div>
          <label htmlFor="hod-staff-email" className="form-label">
            Official Email Address *
          </label>
          <input
            id="hod-staff-email"
            type="email"
            required
            disabled={!!id}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (existingFacultyCheck) setExistingFacultyCheck(null);
            }}
            onBlur={(e) => void inspectHodFacultyEmail(e.target.value)}
            placeholder={
              staffRole === 'LAB_ASSISTANT'
                ? 'lab.assistant@amrit.edu.in'
                : 'faculty.name@amrit.edu.in'
            }
            className="w-full disabled:opacity-60"
          />
          {checkingExisting && (
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#8294BC]">
              Checking directory...
            </p>
          )}
          {!id && existingFacultyCheck?.exists && (
            <div
              role="status"
              className={`mt-2 rounded-xl border p-3 text-xs ${existingFacultyCheck.status === 'existing_available'
                ? 'border-cyan-500/40 bg-cyan-50 text-cyan-950 dark:bg-[#0D213F] dark:text-cyan-100'
                : 'border-rose-500/40 bg-rose-50 text-rose-900 dark:bg-rose-950/40 dark:text-rose-200'
                }`}
            >
              {existingFacultyCheck.message ||
                (existingFacultyCheck.status === 'existing_available'
                  ? `Existing Faculty "${existingFacultyCheck.name || email}" detected. Submitting assigns them to ${hodScope ? formatHodScopeLabel(hodScope) : 'your branch'} with their existing login.`
                  : 'Faculty already assigned to this branch.')}
            </div>
          )}
          {id && (
            <p className="text-xs text-[#64748B] dark:text-[#8294BC] mt-1">
              Login email cannot be edited here.
            </p>
          )}
        </div>

        {/* Mobile / Contact Number */}
        {!id && !isLinkingExistingFaculty && (
          <div>
            <label htmlFor="hod-staff-mobile" className="form-label">
              Mobile Number (Optional)
            </label>
            <input
              id="hod-staff-mobile"
              type="tel"
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              placeholder="e.g. +91 98765 43210"
              className="w-full"
            />
          </div>
        )}

        {/* Department (Locked to HOD Branch, or explicit 11-branch picker for DESH Group HOD) */}
        {hodScope ? (
          <LockedHodBranchField
            id="hod-staff-dept"
            scope={hodScope}
            label="Department / Branch *"
            selectedBranchId={selectedBranchId}
            onBranchChange={(bid) => {
              setSelectedBranchId(bid);
              setExistingFacultyCheck(null);
            }}
            required={Boolean(hodScope.isGroupHod && !id)}
          />
        ) : (
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] px-3.5 py-2.5 text-xs text-[#64748B] dark:border-[#1E3A8A] dark:bg-[#111B40] dark:text-[#8294BC]">
            Loading branch scope...
          </div>
        )}

        {/* Password (for creation) */}
        {!id && !isLinkingExistingFaculty && (
          <>
            <div>
              <label htmlFor="hod-staff-password" className="form-label">
                Initial Login Password *
              </label>
              <div className="relative">
                <input
                  id="hod-staff-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  maxLength={128}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 8 chars (upper, lower, digit, symbol)"
                  className="w-full !pr-11"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-md text-[#64748B] hover:text-[#2563EB] dark:text-[#8294BC] dark:hover:text-[#00E5FF]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
              <PasswordStrengthMeter password={password} email={email} />
            </div>

            <div>
              <label htmlFor="hod-staff-confirm-password" className="form-label">
                Confirm Initial Password *
              </label>
              <input
                id="hod-staff-confirm-password"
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
          </>
        )}

        {/* Submit */}
        <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
          <button
            type="submit"
            disabled={loading || redirecting || checkingExisting || !hodScope || hodScope.invalid || isBlockedExistingEmail}
            className="btn-fintech disabled:opacity-50"
          >
            {loading ? (
              id
                ? 'Updating Staff...'
                : isLinkingExistingFaculty
                  ? 'Assigning Faculty...'
                  : staffRole === 'LAB_ASSISTANT'
                    ? 'Creating Lab Assistant...'
                    : 'Creating Faculty...'
            ) : id ? (
              <>
                <UserCheck className="h-4 w-4" /> Update Staff
              </>
            ) : isLinkingExistingFaculty ? (
              <>
                <UserCheck className="h-4 w-4" /> Assign Faculty to Branch
              </>
            ) : (
              <>
                <Plus className="h-4 w-4" />
                {staffRole === 'LAB_ASSISTANT' ? 'Add Lab Assistant' : 'Add Faculty'}
              </>
            )}
          </button>
          <Link to="/hod/faculty" className="btn-fintech-secondary text-sm">
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
};
