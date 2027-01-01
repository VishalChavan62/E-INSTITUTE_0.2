// src/pages/admin/BranchesPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit2,
  GitBranch,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import ModalDialog from '../../components/ui/ModalDialog';
import PageHeader from '../../components/ui/PageHeader';
import { StatCard } from '../../components/ui/DashboardCard';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import {
  AcademicLevel,
  AdminFacultyRow,
  AdminHodRow,
  AdminStudentRow,
  BranchRow,
  BranchStatus,
  STANDARD_BRANCH_CATALOG,
  fetchBranchesSafe,
  fetchFacultySafe,
  fetchHodsSafe,
  fetchStudentsSafe,
  formatDateShort,
  invalidateBranchesCache,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { invalidateCurrentHodScopeCache } from '../../lib/hodHelpers';
import { invalidateCurrentFacultyContextCache } from '../../lib/facultyHelpers';
import { invalidateCurrentStudentProfileCache } from '../../lib/studentHelpers';

interface DependencySummary {
  hods: number;
  faculty: number;
  students: number;
  subjects: number;
  timetables: number;
  subject_allocations: number;
  theory_sessions: number;
  practicals: number;
  has_dependencies: boolean;
}

const BranchesPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const { confirm } = useFeedback();
  const saveLockRef = useRef(false);
  const deleteLockRef = useRef(false);
  const seedLockRef = useRef(false);

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [faculty, setFaculty] = useState<AdminFacultyRow[]>([]);
  const [students, setStudents] = useState<AdminStudentRow[]>([]);
  const [hods, setHods] = useState<AdminHodRow[]>([]);

  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [migrationPending, setMigrationPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | BranchStatus>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 180);

  // Create/Edit Modal
  const [formOpen, setFormOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<BranchRow | null>(null);
  const [formLevel, setFormLevel] = useState<AcademicLevel>('DIPLOMA');
  const [formName, setFormName] = useState('');
  const [formCode, setFormCode] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formStatus, setFormStatus] = useState<BranchStatus>('ACTIVE');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Safe Delete / Deactivate Modal
  const [deleteTarget, setDeleteTarget] = useState<BranchRow | null>(null);
  const [depLoading, setDepLoading] = useState(false);
  const [dependencies, setDependencies] = useState<DependencySummary | null>(null);
  const [deleteProcessing, setDeleteProcessing] = useState(false);
  const [deleteModalError, setDeleteModalError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, fRes, sRes, hRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchFacultySafe(),
      fetchStudentsSafe(),
      fetchHodsSafe(),
    ]);
    setMigrationPending(bRes.migrationPending);
    const firstErr = bRes.error || fRes.error || sRes.error || hRes.error;
    if (firstErr) setError(firstErr);
    setBranches(bRes.data);
    setFaculty(fRes.data);
    setStudents(sRes.data);
    setHods(hRes.data);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ADMIN') loadData();
  }, [role, loadData]);

  const enrichedRows = useMemo(() => {
    return branches
      .map((branch) => {
        const facCount = faculty.filter((f) => {
          const matched = resolveRecordBranch(
            { branch_id: f.branch_id, academic_level: f.academic_level, branchName: f.department },
            branches
          );
          return matched?.id === branch.id;
        }).length;

        const stuCount = students.filter((s) => {
          const matched = resolveRecordBranch(
            { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
            branches
          );
          return matched?.id === branch.id;
        }).length;

        const activeHod = hods.find(
          (h) =>
            (h.account_status ?? 'ACTIVE') === 'ACTIVE' &&
            (h.branch_id === branch.id ||
              (!h.branch_id &&
                normKey(h.department) !== 'desh' &&
                normKey(h.department) === normKey(branch.branch_name) &&
                (!h.academic_level || h.academic_level === branch.academic_level)))
        );

        return {
          branch,
          facCount,
          stuCount,
          assignedHod: activeHod ? activeHod.name : null,
        };
      })
      .filter((row) => {
        if (levelFilter !== 'ALL' && row.branch.academic_level !== levelFilter) return false;
        if (statusFilter !== 'ALL' && row.branch.status !== statusFilter) return false;
        if (debouncedSearchTerm.trim()) {
          const q = debouncedSearchTerm.trim().toLowerCase();
          const match =
            row.branch.branch_name.toLowerCase().includes(q) ||
            row.branch.branch_code.toLowerCase().includes(q) ||
            (row.assignedHod ?? '').toLowerCase().includes(q);
          if (!match) return false;
        }
        return true;
      });
  }, [branches, faculty, students, hods, levelFilter, statusFilter, debouncedSearchTerm]);

  const openCreateModal = () => {
    setEditingBranch(null);
    setFormLevel('DIPLOMA');
    setFormName('');
    setFormCode('');
    setFormDescription('');
    setFormStatus('ACTIVE');
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (branch: BranchRow) => {
    setEditingBranch(branch);
    setFormLevel(branch.academic_level);
    setFormName(branch.branch_name);
    setFormCode(branch.branch_code);
    setFormDescription(branch.description ?? '');
    setFormStatus(branch.status);
    setFormError(null);
    setFormOpen(true);
  };

  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveLockRef.current || saving) return;
    setFormError(null);
    setSuccess(null);

    const cleanName = sanitizeText(formName, 80);
    const cleanCode = sanitizeText(formCode, 30).toUpperCase();
    const cleanDesc = sanitizeText(formDescription, 400);

    if (cleanName.length < 2) {
      setFormError('Branch name must be at least 2 characters.');
      return;
    }
    if (!/^[A-Z0-9][A-Z0-9_-]{1,29}$/.test(cleanCode)) {
      setFormError('Branch code must be 2–30 characters (letters, numbers, hyphen, or underscore).');
      return;
    }

    const duplicateCode = branches.find(
      (b) =>
        b.id !== editingBranch?.id &&
        b.academic_level === formLevel &&
        b.branch_code.trim().toUpperCase() === cleanCode
    );
    if (duplicateCode) {
      setFormError(`Branch code "${cleanCode}" already exists under ${formLevel}. Branch codes must be unique per academic level.`);
      return;
    }

    const duplicateName = branches.find(
      (b) =>
        b.id !== editingBranch?.id &&
        b.academic_level === formLevel &&
        normKey(b.branch_name) === normKey(cleanName)
    );
    if (duplicateName) {
      setFormError(`Branch "${cleanName}" already exists under ${formLevel}.`);
      return;
    }

    if (editingBranch && editingBranch.status === 'ACTIVE' && formStatus === 'INACTIVE') {
      const ok = await confirm({
        title: 'Deactivate Branch',
        message: `Mark "${cleanName}" (${formLevel}) as Inactive? Active assignments will be preserved as historical records.`,
        confirmLabel: 'Deactivate',
        variant: 'warning',
      });
      if (!ok) return;
    }

    saveLockRef.current = true;
    setSaving(true);
    try {
      const payload = {
        academic_level: formLevel,
        branch_name: cleanName,
        branch_code: cleanCode,
        description: cleanDesc || null,
        status: formStatus,
      };

      const { error: saveErr } = editingBranch
        ? await supabase.from('branches').update(payload).eq('id', editingBranch.id)
        : await supabase.from('branches').insert(payload);

      if (saveErr) {
        setFormError(sanitizeErrorMessage(saveErr, 'Unable to save branch record.'));
        return;
      }

      invalidateBranchesCache();
      invalidateCurrentHodScopeCache();
      invalidateCurrentFacultyContextCache();
      invalidateCurrentStudentProfileCache();
      setFormOpen(false);
      setSuccess(editingBranch ? `Updated branch "${cleanName}" (${formLevel}).` : `Created branch "${cleanName}" (${formLevel}).`);
      await loadData();
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  const handleOpenDeleteCheck = async (branch: BranchRow) => {
    setDeleteTarget(branch);
    setDependencies(null);
    setDeleteModalError(null);
    setDepLoading(true);
    setError(null);

    const { data, error: depErr } = await supabase.rpc('admin_get_branch_dependencies', {
      p_branch_id: branch.id,
    });

    setDepLoading(false);
    if (depErr) {
      setDeleteModalError(
        sanitizeErrorMessage(depErr, 'Unable to verify branch dependencies. Permanent deletion is blocked until dependency check succeeds.')
      );
      setDependencies({
        hods: 0,
        faculty: 0,
        students: 0,
        subjects: 0,
        timetables: 0,
        subject_allocations: 0,
        theory_sessions: 0,
        practicals: 0,
        has_dependencies: true,
      });
      return;
    }

    setDependencies(data as DependencySummary);
  };

  const handleDeactivateBranch = async () => {
    if (!deleteTarget) return;
    setDeleteProcessing(true);
    setDeleteModalError(null);
    const { error: updErr } = await supabase
      .from('branches')
      .update({ status: 'INACTIVE' })
      .eq('id', deleteTarget.id);
    setDeleteProcessing(false);
    if (updErr) {
      setDeleteModalError(sanitizeErrorMessage(updErr, 'Unable to deactivate branch.'));
      return;
    }
    invalidateBranchesCache();
    invalidateCurrentHodScopeCache();
    invalidateCurrentFacultyContextCache();
    invalidateCurrentStudentProfileCache();
    setSuccess(`Branch "${deleteTarget.branch_name}" (${deleteTarget.academic_level}) was safely deactivated (historical records preserved).`);
    setDeleteTarget(null);
    await loadData();
  };

  const handlePermanentDelete = async () => {
    if (!deleteTarget || dependencies?.has_dependencies || deleteLockRef.current || deleteProcessing) return;
    const ok = await confirm({
      title: 'Permanently Delete Branch',
      message: `Permanently delete "${deleteTarget.branch_name}" (${deleteTarget.academic_level})? This action cannot be undone.`,
      confirmLabel: 'Permanently Delete',
      variant: 'danger',
    });
    if (!ok) return;
    deleteLockRef.current = true;
    setDeleteProcessing(true);
    setDeleteModalError(null);
    try {
      const { error: delErr } = await supabase.from('branches').delete().eq('id', deleteTarget.id);
      if (delErr) {
        setDeleteModalError(sanitizeErrorMessage(delErr, 'Unable to delete branch because dependencies exist.'));
        return;
      }
      invalidateBranchesCache();
      invalidateCurrentHodScopeCache();
      invalidateCurrentFacultyContextCache();
      invalidateCurrentStudentProfileCache();
      setSuccess(`Deleted branch "${deleteTarget.branch_name}" (${deleteTarget.academic_level}).`);
      setDeleteTarget(null);
      await loadData();
    } finally {
      deleteLockRef.current = false;
      setDeleteProcessing(false);
    }
  };

  const handleSeedStandardCatalog = async () => {
    if (seedLockRef.current || seeding) return;
    setError(null);
    setSuccess(null);
    const missing = STANDARD_BRANCH_CATALOG.filter(
      (tpl) =>
        !branches.some(
          (b) =>
            b.academic_level === tpl.academic_level &&
            (normKey(b.branch_name) === normKey(tpl.branch_name) ||
              b.branch_code.toUpperCase() === tpl.branch_code.toUpperCase())
        )
    );
    if (missing.length === 0) {
      setSuccess('All 12 standard Diploma & Degree branches are already configured.');
      return;
    }
    const ok = await confirm({
      title: 'Sync Standard Branch Catalog',
      message: `Add ${missing.length} missing standard Diploma & Degree branch record(s)?`,
      confirmLabel: `Add ${missing.length} Branch(es)`,
      variant: 'primary',
    });
    if (!ok) return;
    seedLockRef.current = true;
    setSeeding(true);
    try {
      const { error: seedErr } = await supabase.from('branches').insert(
        missing.map((m) => ({
          academic_level: m.academic_level,
          branch_name: m.branch_name,
          branch_code: m.branch_code,
          status: 'ACTIVE',
        }))
      );
      if (seedErr) {
        setError(sanitizeErrorMessage(seedErr, 'Unable to synchronize branch catalog.'));
        return;
      }
      invalidateBranchesCache();
      invalidateCurrentHodScopeCache();
      invalidateCurrentFacultyContextCache();
      invalidateCurrentStudentProfileCache();
      setSuccess(`Added ${missing.length} standard branch record(s) cleanly.`);
      await loadData();
    } finally {
      seedLockRef.current = false;
      setSeeding(false);
    }
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const diplomaTotal = branches.filter((b) => b.academic_level === 'DIPLOMA').length;
  const degreeTotal = branches.filter((b) => b.academic_level === 'DEGREE').length;
  const activeTotal = branches.filter((b) => b.status === 'ACTIVE').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Branch Management"
        backTo="/admin"
        actions={
          <>
            {!migrationPending && branches.length < 12 && (
              <button
                type="button"
                disabled={seeding}
                onClick={handleSeedStandardCatalog}
                className="btn-fintech-secondary text-xs sm:text-sm"
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{seeding ? 'Syncing…' : 'Sync Default 12 Branches'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={migrationPending}
              onClick={openCreateModal}
              className="btn-fintech text-xs sm:text-sm"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add Branch</span>
            </button>
          </>
        }
      />

      {migrationPending && (
        <div role="alert" className="alert-warn text-xs sm:text-sm">
          Branch directory is not initialized yet. Contact your administrator.
        </div>
      )}

      {error && <div role="alert" className="alert-error">{error}</div>}
      {success && <div role="status" className="alert-success">{success}</div>}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Branches" value={branches.length} icon={GitBranch} />
        <StatCard label="Diploma Wing" value={diplomaTotal} icon={Layers} />
        <StatCard label="Degree Wing" value={degreeTotal} icon={Layers} />
        <StatCard label="Active Branches" value={activeTotal} accent="emerald" icon={CheckCircle2} />
      </div>

      {/* Filters Ribbon */}
      <div className="no-print card-fintech !p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2">
            <label htmlFor="branch-search" className="form-label">Search Branch / Code / HOD</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
              <input
                id="branch-search"
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search e.g. Computer, DIP-COMP, EXTC..."
                className="w-full !pl-9"
              />
            </div>
          </div>
          <div>
            <label htmlFor="branch-level-filter" className="form-label">Academic Level</label>
            <select
              id="branch-level-filter"
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value as 'ALL' | AcademicLevel)}
              className="w-full"
            >
              <option value="ALL">All Levels (Diploma &amp; Degree)</option>
              <option value="DIPLOMA">Diploma Only</option>
              <option value="DEGREE">Degree Only</option>
            </select>
          </div>
          <div>
            <label htmlFor="branch-status-filter" className="form-label">Status</label>
            <select
              id="branch-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | BranchStatus)}
              className="w-full"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>
          </div>
        </div>
      </div>

      {/* Branches Table */}
      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : enrichedRows.length === 0 ? (
        <EmptyState
          title="No branches match your filters"
          message="Adjust your academic level, status, or keyword filters—or create a new branch."
          action={
            searchTerm || levelFilter !== 'ALL' || statusFilter !== 'ALL' ? (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setLevelFilter('ALL');
                  setStatusFilter('ALL');
                }}
                className="btn-fintech-secondary text-xs"
              >
                Clear Filters
              </button>
            ) : undefined
          }
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Branches directory" className="table-shell">
          <table className="min-w-[820px]">
            <caption className="sr-only">Diploma and Degree Branches Directory</caption>
            <thead>
              <tr>
                <th scope="col">Branch Name</th>
                <th scope="col">Branch Code</th>
                <th scope="col">Academic Level</th>
                <th scope="col">Faculty Count</th>
                <th scope="col">Student Count</th>
                <th scope="col">Assigned HOD</th>
                <th scope="col">Status</th>
                <th scope="col">Created Date</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {enrichedRows.map(({ branch, facCount, stuCount, assignedHod }) => (
                <tr key={branch.id}>
                  <td>
                    <div className="font-bold">{branch.branch_name}</div>
                    {branch.description && (
                      <div
                        title={branch.description}
                        className="max-w-xs truncate text-[11px] text-[#64748B] dark:text-[#8294BC]"
                      >
                        {branch.description}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className="font-mono text-xs font-semibold text-[#1D4ED8] dark:text-[#00E5FF]">
                      {branch.branch_code}
                    </span>
                  </td>
                  <td>
                    <span className={branch.academic_level === 'DIPLOMA' ? 'badge-amethyst' : 'badge-green'}>
                      {branch.academic_level}
                    </span>
                  </td>
                  <td className="tabular-nums font-bold">{facCount}</td>
                  <td className="tabular-nums font-bold">{stuCount}</td>
                  <td>
                    {assignedHod ? (
                      <span className="font-medium">{assignedHod}</span>
                    ) : (
                      <span className="badge-amber">Unassigned</span>
                    )}
                  </td>
                  <td>
                    <span className={branch.status === 'ACTIVE' ? 'badge-green' : 'badge-rose'}>
                      {branch.status}
                    </span>
                  </td>
                  <td className="text-xs text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                    {formatDateShort(branch.created_at)}
                  </td>
                  <td className="no-print whitespace-nowrap text-right">
                    <div className="inline-flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => openEditModal(branch)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenDeleteCheck(branch)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{branch.status === 'ACTIVE' ? 'Deactivate / Delete' : 'Delete'}</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit Branch Modal */}
      <ModalDialog
        open={formOpen}
        onClose={() => setFormOpen(false)}
        preventClose={saving}
        title={editingBranch ? 'Edit Branch' : 'Add Branch'}
        maxWidthClass="max-w-lg"
      >
        {formError && <p role="alert" className="alert-error text-xs">{formError}</p>}

        <form onSubmit={handleSaveBranch} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="branch-form-level" className="form-label">
                Academic Level <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <select
                id="branch-form-level"
                value={formLevel}
                onChange={(e) => setFormLevel(e.target.value as AcademicLevel)}
                className="w-full"
                required
              >
                <option value="DIPLOMA">Diploma</option>
                <option value="DEGREE">Degree</option>
              </select>
            </div>

            <div>
              <label htmlFor="branch-form-status" className="form-label">
                Branch Status <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <select
                id="branch-form-status"
                value={formStatus}
                onChange={(e) => setFormStatus(e.target.value as BranchStatus)}
                className="w-full"
              >
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="branch-form-name" className="form-label">
                Branch Name <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="branch-form-name"
                type="text"
                required
                maxLength={80}
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. Computer, IF, CS-IOT"
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="branch-form-code" className="form-label">
                Unique Branch Code <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="branch-form-code"
                type="text"
                required
                maxLength={30}
                value={formCode}
                onChange={(e) => setFormCode(e.target.value.toUpperCase())}
                placeholder={formLevel === 'DIPLOMA' ? 'e.g. DIP-COMP' : 'e.g. DEG-COMP'}
                className="w-full uppercase font-mono"
              />
            </div>
          </div>

          <div>
            <label htmlFor="branch-form-desc" className="form-label">Description (Optional)</label>
            <textarea
              id="branch-form-desc"
              rows={3}
              maxLength={400}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder="Brief academic program details..."
              className="w-full"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => setFormOpen(false)}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn-fintech text-xs sm:text-sm">
              <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{saving ? 'Saving…' : editingBranch ? 'Save Branch Changes' : 'Create Branch'}</span>
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Dependency-Checked Delete / Soft-Deactivate Modal */}
      <ModalDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        preventClose={deleteProcessing}
        title={`Branch Lifecycle: ${deleteTarget?.branch_name ?? ''} (${deleteTarget?.academic_level ?? ''})`}
        maxWidthClass="max-w-lg"
      >
        {deleteModalError && <div role="alert" className="alert-error text-xs">{deleteModalError}</div>}

        {depLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-[#475569] dark:text-[#B8C7E8]">
            <RefreshCw className="h-4 w-4 animate-spin text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
            <span>Checking linked HODs, faculty, students, subjects, and sessions…</span>
          </div>
        ) : dependencies ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
              {[
                { label: 'HODs', val: dependencies.hods },
                { label: 'Faculty', val: dependencies.faculty },
                { label: 'Students', val: dependencies.students },
                { label: 'Subjects', val: dependencies.subjects },
                { label: 'Timetables', val: dependencies.timetables },
                { label: 'Allocations', val: dependencies.subject_allocations },
                { label: 'Theory Sess.', val: dependencies.theory_sessions },
                { label: 'Practicals', val: dependencies.practicals },
              ].map((d) => (
                <div key={d.label} className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-2.5 dark:border-[#3B82F6]/20 dark:bg-[#111B40]">
                  <div className="text-[11px] text-[#64748B] dark:text-[#B8C7E8]">{d.label}</div>
                  <div className="text-base font-extrabold tabular-nums">{d.val}</div>
                </div>
              ))}
            </div>

            {dependencies.has_dependencies ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/40 dark:text-amber-200">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="font-bold">Permanent Delete Blocked</div>
                  <div>
                    Historical records or active users are linked to this branch. Use <strong>Soft Deactivate</strong> to mark it Inactive while preserving all academic history.
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/35 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>Zero dependencies found. You may safely deactivate or permanently delete this branch record.</div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleteProcessing}
                onClick={() => setDeleteTarget(null)}
                className="btn-fintech-secondary text-xs sm:text-sm"
              >
                Close
              </button>
              {deleteTarget?.status === 'ACTIVE' && (
                <button
                  type="button"
                  disabled={deleteProcessing}
                  onClick={handleDeactivateBranch}
                  className="btn-fintech text-xs sm:text-sm"
                >
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{deleteProcessing ? 'Updating…' : 'Soft Deactivate Branch'}</span>
                </button>
              )}
              {!dependencies.has_dependencies && (
                <button
                  type="button"
                  disabled={deleteProcessing}
                  onClick={handlePermanentDelete}
                  className="btn-danger text-xs sm:text-sm"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Permanently Delete</span>
                </button>
              )}
            </div>
          </div>
        ) : null}
      </ModalDialog>
    </div>
  );
};

export default BranchesPage;
