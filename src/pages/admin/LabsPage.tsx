// src/pages/admin/LabsPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Edit2, FlaskConical, Monitor, Plus, RefreshCw, Save, Search, Trash2 } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { isValidUuid, sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import {
  AcademicLevel,
  BranchRow,
  fetchAllPages,
  fetchBranchesSafe,
  formatBranchLabel,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { fetchLabComputerCountsByLabIds } from '../../lib/labInventoryHelpers';
import { mutateWithOptionalScope } from '../../lib/hodHelpers';
import { BranchSelect, CourseTypeSelect } from '../../components/common/BranchSubjectSelect';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import ModalDialog from '../../components/ui/ModalDialog';
import LabSystemsGridPanel from '../../components/lab/LabSystemsGridPanel';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

interface LabRow {
  id: string;
  name: string;
  lab_code?: string | null;
  location?: string | null;
  department?: string | null;
  branch_id?: string | null;
}

export const LabsList: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const navigate = useNavigate();

  const [rows, setRows] = useState<LabRow[]>([]);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [branchFilterId, setBranchFilterId] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 180);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LabRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pcCountsByLab, setPcCountsByLab] = useState<Record<string, number>>({});
  const [manageSystemsLab, setManageSystemsLab] = useState<LabRow | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, labsRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchAllPages<LabRow>((from, to) =>
        supabase
          .from('labs')
          .select('id,name,location,department,branch_id')
          .order('name')
          .order('id')
          .range(from, to)
      ),
    ]);

    const firstErr =
      bRes.error ||
      (labsRes.error ? sanitizeErrorMessage(labsRes.error, 'Unable to load laboratories.') : null);
    if (firstErr) setError(firstErr);
    setBranches(bRes.data);
    const loadedLabs = labsRes.error ? [] : labsRes.data;
    setRows(loadedLabs);
    if (!labsRes.error && loadedLabs.length > 0) {
      const pcRes = await fetchLabComputerCountsByLabIds(loadedLabs.map((r) => r.id));
      setPcCountsByLab(pcRes.counts);
    } else {
      setPcCountsByLab({});
    }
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
    const q = debouncedSearchTerm.trim().toLowerCase();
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
          (r.location ?? '').toLowerCase().includes(q) ||
          (r.department ?? '').toLowerCase().includes(q) ||
          (matched?.branch_name ?? '').toLowerCase().includes(q) ||
          (matched?.branch_code ?? '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [rows, rowBranchMap, branchFilterId, levelFilter, debouncedSearchTerm]);

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    setSuccess(null);
    const { error: delErr } = await supabase.from('labs').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setError(sanitizeErrorMessage(delErr, 'Failed to delete laboratory.'));
      setDeleteTarget(null);
      return;
    }
    setDeleteTarget(null);
    setSuccess('Laboratory removed successfully.');
    await loadData();
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Lab Management"
        badge={<span className="badge-amethyst tabular-nums">{filteredRows.length} labs</span>}
        backTo="/admin"
        backLabel="Dashboard"
        actions={
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={loadData} disabled={loading} className="btn-fintech-secondary text-xs sm:text-sm">
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <Link to="/admin/labs/create" className="btn-fintech text-xs sm:text-sm">
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add Lab</span>
            </Link>
          </div>
        }
      />

      {error && <div role="alert" className="alert-error">{error}</div>}
      {success && <div role="status" className="alert-success">{success}</div>}

      <div className="card-fintech space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="adm-lab-level-filter" className="form-label">Course Type</label>
            <CourseTypeSelect
              id="adm-lab-level-filter"
              mode="filter"
              value={levelFilter}
              onChange={(lvl) => {
                setLevelFilter((lvl || 'ALL') as 'ALL' | AcademicLevel);
                setBranchFilterId('');
              }}
            />
          </div>
          <div>
            <label htmlFor="adm-lab-branch-filter" className="form-label">Branch</label>
            <BranchSelect
              id="adm-lab-branch-filter"
              mode="filter"
              valueKey="id"
              value={branchFilterId}
              onChange={(id) => setBranchFilterId(id)}
              branches={branches}
              academicLevel={levelFilter}
            />
          </div>
          <div>
            <label htmlFor="adm-lab-search" className="form-label">Search Labs</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
              <input
                id="adm-lab-search"
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Lab name, location or branch..."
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
          icon={FlaskConical}
          title={rows.length === 0 ? 'No laboratories found' : 'No matching laboratories'}
          message={
            rows.length === 0
              ? 'Get started by adding your first laboratory.'
              : 'Try adjusting your Course Type, Branch, or search filter.'
          }
          action={
            rows.length === 0 ? (
              <Link to="/admin/labs/create" className="btn-fintech text-xs">Add Lab</Link>
            ) : undefined
          }
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Laboratories table" className="table-shell">
          <table className="min-w-[640px]">
            <caption className="sr-only">Lab Management directory</caption>
            <thead>
              <tr>
                <th scope="col">Lab Name</th>
                <th scope="col">Course Type</th>
                <th scope="col">Branch</th>
                <th scope="col">Location</th>
                <th scope="col">Registered PCs</th>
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
                    <td>{row.location || '—'}</td>
                    <td className="tabular-nums">
                      <span className="badge-neutral">{pcCountsByLab[row.id] ?? 0} PCs</span>
                    </td>
                    <td className="no-print text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setManageSystemsLab(row)}
                          aria-label={`Manage PCs for ${row.name}`}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold text-cyan-700 hover:bg-cyan-50 dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                        >
                          <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>PCs</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate(`/admin/labs/edit/${row.id}`)}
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
        title="Delete laboratory"
        message={`Are you sure you want to delete "${deleteTarget?.name ?? 'this laboratory'}"? This action cannot be undone.`}
        confirmLabel="Delete"
        variant="danger"
        loading={deleting}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />

      <ModalDialog
        open={Boolean(manageSystemsLab)}
        onClose={() => setManageSystemsLab(null)}
        title={`Lab Systems · ${manageSystemsLab?.name ?? ''}`}
        subtitle={
          manageSystemsLab
            ? (() => {
                const b = rowBranchMap.get(manageSystemsLab.id);
                return b ? formatBranchLabel(b, true) : undefined;
              })()
            : undefined
        }
        maxWidthClass="max-w-5xl"
      >
        {manageSystemsLab && (
          <LabSystemsGridPanel
            labId={manageSystemsLab.id}
            labName={manageSystemsLab.name}
            labCode={manageSystemsLab.lab_code}
            labLocation={manageSystemsLab.location}
            branchLabel={(() => {
              const b = rowBranchMap.get(manageSystemsLab.id);
              return b ? formatBranchLabel(b, true) : manageSystemsLab.department ?? undefined;
            })()}
            mode="manage"
            compactHeader
            onCountChange={(targetId, count) =>
              setPcCountsByLab((prev) => ({ ...prev, [targetId]: count }))
            }
          />
        )}
      </ModalDialog>
    </div>
  );
};

export const LabForm: React.FC = () => {
  const { id } = useParams<{ id?: string }>();
  const { role } = React.useContext(AuthContext);
  const navigate = useNavigate();
  const isEdit = Boolean(id);

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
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
        setError('Invalid lab identifier.');
        setLoadFailed(true);
        setLoading(false);
        return;
      }

      const [bRes, labRes] = await Promise.all([
        fetchBranchesSafe(),
        id
          ? supabase
              .from('labs')
              .select('id,name,location,department,branch_id')
              .eq('id', id)
              .single()
          : Promise.resolve({ data: null, error: null }),
      ]);

      setBranches(bRes.data);
      if (bRes.error) setError(bRes.error);

      if (id) {
        if (labRes.error || !labRes.data) {
          setError(sanitizeErrorMessage(labRes.error, 'Unable to load laboratory.'));
          setLoadFailed(true);
        } else {
          const row = labRes.data as LabRow;
          setName(row.name ?? '');
          setLocation(row.location ?? '');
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
      setError('Lab name is required.');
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
      location: sanitizeText(location, 120) || null,
      department: resolvedDept,
    };

    const res = await mutateWithOptionalScope(
      basePayload,
      { branchId: resolvedBranchId, academicLevel: resolvedLevel },
      async (finalPayload) =>
        isEdit && id
          ? await supabase.from('labs').update(finalPayload).eq('id', id)
          : await supabase.from('labs').insert(finalPayload)
    );

    setSaving(false);
    if (res.error) {
      setError(sanitizeErrorMessage(res.error, 'Unable to save laboratory.'));
      return;
    }

    navigate('/admin/labs');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={isEdit ? 'Edit Laboratory' : 'Add Laboratory'}
        backTo="/admin/labs"
        backLabel="Back to Labs"
      />

      {error && <div role="alert" className="alert-error max-w-lg">{error}</div>}

      {loading ? (
        <div className="card-fintech max-w-lg">
          <LoadingSkeleton rows={4} />
        </div>
      ) : loadFailed ? null : (
        <form onSubmit={handleSubmit} className="card-fintech max-w-lg space-y-4">
          <div>
            <label htmlFor="adm-lab-name" className="form-label">
              Lab Name <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
            </label>
            <input
              id="adm-lab-name"
              type="text"
              required
              maxLength={80}
              placeholder="e.g. Computer Lab 1"
              className="w-full"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="adm-lab-level" className="form-label">
                Course Type <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <CourseTypeSelect
                id="adm-lab-level"
                required={!isEdit || !legacyDept}
                value={academicLevel}
                onChange={(lvl) => {
                  setAcademicLevel((lvl === 'ALL' ? '' : lvl) as '' | AcademicLevel);
                  setBranchId('');
                }}
              />
            </div>
            <div>
              <label htmlFor="adm-lab-branch" className="form-label">
                Branch <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <BranchSelect
                id="adm-lab-branch"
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
            <label htmlFor="adm-lab-loc" className="form-label">Location</label>
            <input
              id="adm-lab-loc"
              type="text"
              maxLength={120}
              placeholder="e.g. Block B, 2nd Floor"
              className="w-full"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <button type="button" disabled={saving} onClick={() => navigate('/admin/labs')} className="btn-fintech-secondary text-xs sm:text-sm">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn-fintech text-xs sm:text-sm">
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Saving…' : isEdit ? 'Update Lab' : 'Create Lab'}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
