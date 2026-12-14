// src/pages/admin/ClassroomsPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Building2, Edit2, Plus, RefreshCw, Save, Search, Trash2 } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { isValidUuid, sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import {
  AcademicLevel,
  BranchRow,
  fetchAllPages,
  fetchBranchesSafe,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { mutateWithOptionalScope } from '../../lib/hodHelpers';
import { BranchSelect, CourseTypeSelect } from '../../components/common/BranchSubjectSelect';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

interface ClassroomRow {
  id: string;
  name: string;
  capacity?: number | null;
  department?: string | null;
  branch_id?: string | null;
}

export const ClassroomsList: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const navigate = useNavigate();

  const [rows, setRows] = useState<ClassroomRow[]>([]);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [branchFilterId, setBranchFilterId] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ClassroomRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, clsRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchAllPages<ClassroomRow>((from, to) =>
        supabase
          .from('classrooms')
          .select('id,name,capacity,department,branch_id')
          .order('name')
          .order('id')
          .range(from, to)
      ),
    ]);

    const firstErr =
      bRes.error ||
      (clsRes.error ? sanitizeErrorMessage(clsRes.error, 'Unable to load classrooms.') : null);
    if (firstErr) setError(firstErr);
    setBranches(bRes.data);
    setRows(clsRes.error ? [] : clsRes.data);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ADMIN') loadData();
  }, [role, loadData]);

  const rowBranchMap = useMemo(() => {
    const map = new Map<string, BranchRow | null>();
    rows.forEach((r) => {
      map.set(
        r.id,
        resolveRecordBranch({ branch_id: r.branch_id, branchName: r.department }, branches)
      );
    });
    return map;
  }, [rows, branches]);

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return rows.filter((r) => {
      const matched = rowBranchMap.get(r.id) ?? null;
      if (branchFilterId) {
        if (matched?.id !== branchFilterId) return false;
      } else if (levelFilter !== 'ALL') {
        if (matched?.academic_level !== levelFilter) return false;
      }
      if (q) {
        const hit =
          r.name.toLowerCase().includes(q) ||
          (r.department ?? '').toLowerCase().includes(q) ||
          (matched?.branch_name ?? '').toLowerCase().includes(q) ||
          (matched?.branch_code ?? '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [rows, rowBranchMap, branchFilterId, levelFilter, searchTerm]);

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    setSuccess(null);
    const { error: delErr } = await supabase.from('classrooms').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setError(sanitizeErrorMessage(delErr, 'Failed to delete classroom.'));
      setDeleteTarget(null);
      return;
    }
    setDeleteTarget(null);
    setSuccess('Classroom removed successfully.');
    await loadData();
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Classroom Management"
        subtitle="Manage classrooms mapped by Course Type (Diploma / Degree) and Branch."
        badge={<span className="badge-amethyst tabular-nums">{filteredRows.length} classrooms</span>}
        backTo="/admin"
        backLabel="Dashboard"
        actions={
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={loadData} disabled={loading} className="btn-fintech-secondary text-xs sm:text-sm">
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <Link to="/admin/classrooms/create" className="btn-fintech text-xs sm:text-sm">
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add Classroom</span>
            </Link>
          </div>
        }
      />

      {error && <div role="alert" className="alert-error">{error}</div>}
      {success && <div role="status" className="alert-success">{success}</div>}

      <div className="card-fintech space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="adm-cls-level-filter" className="form-label">Course Type</label>
            <CourseTypeSelect
              id="adm-cls-level-filter"
              mode="filter"
              value={levelFilter}
              onChange={(lvl) => {
                setLevelFilter((lvl || 'ALL') as 'ALL' | AcademicLevel);
                setBranchFilterId('');
              }}
            />
          </div>
          <div>
            <label htmlFor="adm-cls-branch-filter" className="form-label">Branch</label>
            <BranchSelect
              id="adm-cls-branch-filter"
              mode="filter"
              valueKey="id"
              value={branchFilterId}
              onChange={(id) => setBranchFilterId(id)}
              branches={branches}
              academicLevel={levelFilter}
            />
          </div>
          <div>
            <label htmlFor="adm-cls-search" className="form-label">Search Classrooms</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
              <input
                id="adm-cls-search"
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Room name or branch..."
                className="w-full !pl-9"
              />
            </div>
          </div>
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filteredRows.length === 0 ? (
        <EmptyState
          icon={Building2}
          title={rows.length === 0 ? 'No classrooms found' : 'No matching classrooms'}
          message={
            rows.length === 0
              ? 'Get started by adding your first classroom.'
              : 'Try adjusting your Course Type, Branch, or search filter.'
          }
          action={
            rows.length === 0 ? (
              <Link to="/admin/classrooms/create" className="btn-fintech text-xs">Add Classroom</Link>
            ) : undefined
          }
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Classrooms table" className="table-shell">
          <table className="min-w-[620px]">
            <caption className="sr-only">Classroom Management directory</caption>
            <thead>
              <tr>
                <th scope="col">Classroom</th>
                <th scope="col">Course Type</th>
                <th scope="col">Branch</th>
                <th scope="col">Capacity</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => {
                const matched = rowBranchMap.get(row.id) ?? null;
                return (
                  <tr key={row.id}>
                    <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{row.name}</td>
                    <td>
                      <span
                        className={
                          matched?.academic_level === 'DIPLOMA'
                            ? 'badge-amethyst'
                            : matched?.academic_level === 'DEGREE'
                              ? 'badge-green'
                              : 'badge-amber'
                        }
                      >
                        {matched?.academic_level ?? 'UNASSIGNED'}
                      </span>
                    </td>
                    <td>
                      {matched ? (
                        <span>
                          {matched.branch_name}{' '}
                          <span className="text-[11px] text-[#64748B] dark:text-[#8294BC]">({matched.branch_code})</span>
                        </span>
                      ) : (
                        row.department || '—'
                      )}
                    </td>
                    <td className="tabular-nums">{row.capacity ?? '—'}</td>
                    <td className="no-print text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => navigate(`/admin/classrooms/edit/${row.id}`)}
                          aria-label={`Edit ${row.name}`}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                        >
                          <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(row)}
                          aria-label={`Delete ${row.name}`}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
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
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete classroom"
        message={`Are you sure you want to delete "${deleteTarget?.name ?? 'this classroom'}"? This action cannot be undone.`}
        confirmLabel="Delete"
        variant="danger"
        loading={deleting}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
};

export const ClassroomForm: React.FC = () => {
  const { id } = useParams<{ id?: string }>();
  const { role } = React.useContext(AuthContext);
  const navigate = useNavigate();
  const isEdit = Boolean(id);

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [name, setName] = useState('');
  const [capacity, setCapacity] = useState('');
  const [academicLevel, setAcademicLevel] = useState<'' | AcademicLevel>('DIPLOMA');
  const [branchId, setBranchId] = useState('');
  const [legacyDept, setLegacyDept] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'ADMIN') return;
    const init = async () => {
      setLoading(true);
      setLoadFailed(false);
      setError(null);

      if (id && !isValidUuid(id)) {
        setError('Invalid classroom identifier.');
        setLoadFailed(true);
        setLoading(false);
        return;
      }

      const [bRes, clsRes] = await Promise.all([
        fetchBranchesSafe(),
        id
          ? supabase
              .from('classrooms')
              .select('id,name,capacity,department,branch_id')
              .eq('id', id)
              .single()
          : Promise.resolve({ data: null, error: null }),
      ]);

      setBranches(bRes.data);
      if (bRes.error) setError(bRes.error);

      if (id) {
        if (clsRes.error || !clsRes.data) {
          setError(sanitizeErrorMessage(clsRes.error, 'Unable to load classroom.'));
          setLoadFailed(true);
        } else {
          const row = clsRes.data as ClassroomRow;
          setName(row.name ?? '');
          setCapacity(row.capacity != null ? String(row.capacity) : '');
          setLegacyDept(row.department ?? '');
          const matched = resolveRecordBranch(
            { branch_id: row.branch_id, branchName: row.department },
            bRes.data
          );
          if (matched) {
            setAcademicLevel(matched.academic_level);
            setBranchId(matched.id);
          } else {
            setAcademicLevel('');
            setBranchId('');
          }
        }
      }

      setLoading(false);
    };
    init();
  }, [role, id]);

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || loadFailed) return;

    const cleanName = sanitizeText(name, 80);
    if (!cleanName) {
      setError('Classroom name is required.');
      return;
    }

    const parsedCap = capacity.trim() === '' ? null : Number(capacity);
    if (parsedCap !== null && (!Number.isFinite(parsedCap) || parsedCap < 1)) {
      setError('Capacity must be a positive number.');
      return;
    }

    const selectedBranch = branches.find((b) => b.id === branchId) ?? null;
    if (!selectedBranch && !(isEdit && legacyDept.trim())) {
      setError('Please select a valid Course Type and Branch.');
      return;
    }

    const resolvedDept = selectedBranch?.branch_name ?? legacyDept.trim();
    const resolvedLevel = selectedBranch?.academic_level ?? (academicLevel || null);
    const resolvedBranchId = selectedBranch?.id ?? null;

    setSaving(true);
    setError(null);

    const basePayload = {
      name: cleanName,
      capacity: parsedCap !== null ? Math.round(parsedCap) : null,
      department: resolvedDept,
    };

    const res = await mutateWithOptionalScope(
      basePayload,
      { branchId: resolvedBranchId, academicLevel: resolvedLevel },
      async (finalPayload) =>
        isEdit && id
          ? await supabase.from('classrooms').update(finalPayload).eq('id', id)
          : await supabase.from('classrooms').insert(finalPayload)
    );

    setSaving(false);
    if (res.error) {
      setError(sanitizeErrorMessage(res.error, 'Unable to save classroom.'));
      return;
    }

    navigate('/admin/classrooms');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={isEdit ? 'Edit Classroom' : 'Add Classroom'}
        subtitle="Assign classroom capacity along with Course Type and Branch ownership."
        backTo="/admin/classrooms"
        backLabel="Back to Classrooms"
      />

      {error && <div role="alert" className="alert-error max-w-lg">{error}</div>}

      {loading ? (
        <div className="card-fintech max-w-lg">
          <LoadingSkeleton rows={4} />
        </div>
      ) : loadFailed ? null : (
        <form onSubmit={handleSubmit} className="card-fintech max-w-lg space-y-4">
          <div>
            <label htmlFor="adm-cls-name" className="form-label">
              Classroom Name <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
            </label>
            <input
              id="adm-cls-name"
              type="text"
              required
              maxLength={80}
              placeholder="e.g. Room 101"
              className="w-full"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="adm-cls-level" className="form-label">
                Course Type <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <CourseTypeSelect
                id="adm-cls-level"
                required={!isEdit || !legacyDept}
                value={academicLevel}
                onChange={(lvl) => {
                  setAcademicLevel((lvl === 'ALL' ? '' : lvl) as '' | AcademicLevel);
                  setBranchId('');
                }}
              />
            </div>
            <div>
              <label htmlFor="adm-cls-branch" className="form-label">
                Branch <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <BranchSelect
                id="adm-cls-branch"
                required={!isEdit || !legacyDept}
                valueKey="id"
                value={branchId}
                onChange={(val) => setBranchId(val)}
                branches={branches}
                academicLevel={academicLevel}
                includeInactive={isEdit}
                legacyLabel={legacyDept && normKey(legacyDept) ? legacyDept : undefined}
              />
            </div>
          </div>

          <div>
            <label htmlFor="adm-cls-cap" className="form-label">Capacity</label>
            <input
              id="adm-cls-cap"
              type="number"
              min={1}
              placeholder="e.g. 60"
              className="w-full"
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <button type="button" disabled={saving} onClick={() => navigate('/admin/classrooms')} className="btn-fintech-secondary text-xs sm:text-sm">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn-fintech text-xs sm:text-sm">
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Saving…' : isEdit ? 'Update Classroom' : 'Create Classroom'}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
