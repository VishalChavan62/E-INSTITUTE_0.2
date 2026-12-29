// src/pages/hod/HodLabsPage.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { FlaskConical, Monitor } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { isValidUuid, sanitizeErrorMessage } from '../../lib/security';
import { fetchBranchesSafe } from '../../lib/adminHelpers';
import { fetchLabComputerCountsByLabIds } from '../../lib/labInventoryHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  getHodAllowedBranches,
  HodBranchScope,
  matchesHodRecordScope,
  mutateWithOptionalScope,
  resolveHodTargetBranch,
} from '../../lib/hodHelpers';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import ModalDialog from '../../components/ui/ModalDialog';
import LabSystemsGridPanel from '../../components/lab/LabSystemsGridPanel';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

interface Lab {
  id: string;
  name: string;
  lab_code?: string | null;
  location: string | null;
  department?: string | null;
  branch_id?: string | null;
}

const HodLabsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [rows, setRows] = useState<Lab[]>([]);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const hodDepartment = hodScope && !hodScope.invalid ? hodScope.branchName : null;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<Lab | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [pcCountsByLab, setPcCountsByLab] = useState<Record<string, number>>({});
  const [viewSystemsLab, setViewSystemsLab] = useState<Lab | null>(null);

  const loadLabs = useCallback(async () => {
    setLoading(true);
    setError(null);
    const bRes = await fetchBranchesSafe();
    const scope = await getCurrentHodScope(bRes.data);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'Your HOD profile does not have a valid assigned branch.');
      setRows([]);
      setLoading(false);
      return;
    }

    const allowedIds = getHodAllowedBranches(scope).map((b) => b.id);
    let query = supabase
      .from('labs')
      .select('id,name,location,department,branch_id')
      .order('name', { ascending: true });
    if (scope.isGroupHod && allowedIds.length > 0) {
      query = query.in('branch_id', allowedIds);
    } else {
      query = query.ilike('department', scope.branchName ?? '');
      if (scope.branchId && isValidUuid(scope.branchId)) {
        query = query.or(`branch_id.eq.${scope.branchId},branch_id.is.null`);
      }
    }

    const labRes = await query;

    if (labRes.error && labRes.error.message.includes('department')) {
      const fallbackRes = await supabase
        .from('labs')
        .select('id,name,location')
        .order('name', { ascending: true });
      if (fallbackRes.error) setError(sanitizeErrorMessage(fallbackRes.error, 'Failed to load laboratories.'));
      else {
        setRows((fallbackRes.data as Lab[]) ?? []);
        setError('Department-scoped laboratory fields are not initialized yet. Contact your system administrator.');
      }
    } else if (labRes.error) {
      setError(sanitizeErrorMessage(labRes.error, 'Failed to load laboratories.'));
    } else {
      const scoped = ((labRes.data as any[]) ?? []).filter((r) => matchesHodRecordScope(r, scope, bRes.data));
      setRows(scoped as Lab[]);
      const pcRes = await fetchLabComputerCountsByLabIds(scoped.map((r: any) => r.id));
      setPcCountsByLab(pcRes.counts);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadLabs();
  }, [role, loadLabs]);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setLocation('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setSuccess(null);
    if (!hodDepartment) {
      setError('Your HOD profile does not have an assigned department. Contact Admin to assign your department.');
      return;
    }
    if (!name.trim()) {
      setError('Lab name is required.');
      return;
    }

    if (!hodScope || hodScope.invalid || (!hodDepartment && !hodScope.isGroupHod)) {
      setError(hodScope?.error || 'Your HOD account does not have a valid assigned branch.');
      return;
    }

    const targetBranch = resolveHodTargetBranch(hodScope, selectedBranchId || null);
    if (!targetBranch) {
      setError('Select an actual branch from your assigned group before saving.');
      return;
    }

    setSaving(true);
    const payload = {
      name: name.trim(),
      location: location.trim() || null,
      department: targetBranch.branch_name,
    };

    const res = await mutateWithOptionalScope(
      payload,
      { branchId: targetBranch.id, academicLevel: targetBranch.academic_level },
      async (finalPayload) =>
        editingId
          ? await supabase.from('labs').update(finalPayload).eq('id', editingId)
          : await supabase.from('labs').insert(finalPayload)
    );
    setSaving(false);

    if (res.error) {
      setError(sanitizeErrorMessage(res.error, editingId ? 'Failed to update lab.' : 'Failed to add lab.'));
      return;
    }
    setSuccess(editingId ? 'Lab updated.' : 'Lab added.');

    resetForm();
    loadLabs();
  };

  const handleEdit = (l: Lab) => {
    setEditingId(l.id);
    setName(l.name);
    setLocation(l.location ?? '');
    setSelectedBranchId(l.branch_id ?? '');
    setError(null);
    setSuccess(null);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    setError(null);
    setSuccess(null);
    const { error: delErr } = await supabase.from('labs').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete laboratory.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Lab deleted.');
    loadLabs();
  };

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Lab Management"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : undefined
        }
        badge={<span className="badge-amethyst tabular-nums">{rows.length} labs</span>}
        backTo="/hod"
        backLabel="Back to Dashboard"
      />

      {!loading && (!hodScope || hodScope.invalid) && (
        <p role="alert" className="alert-error">
          {hodScope?.error || 'Your HOD profile does not have an assigned department. Contact Admin before adding laboratories.'}
        </p>
      )}

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleSubmit} className="no-print card-fintech space-y-4">
        <h2 className="section-title">{editingId ? 'Edit Laboratory' : 'Add Laboratory'}</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 sm:items-end">
          {hodScope && (
            <LockedHodBranchField
              id="hod-lab-locked-branch"
              scope={hodScope}
              required={Boolean(hodScope.isGroupHod)}
              selectedBranchId={selectedBranchId}
              onBranchChange={hodScope.isGroupHod ? setSelectedBranchId : undefined}
            />
          )}
          <div>
            <label htmlFor="hod-lab-name" className="form-label">Lab Name *</label>
            <input
              id="hod-lab-name"
              type="text"
              required
              placeholder="e.g. AI & ML Lab"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="hod-lab-loc" className="form-label">Location</label>
            <input
              id="hod-lab-loc"
              type="text"
              placeholder="e.g. Block B, 2nd Floor"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="w-full"
            />
          </div>
          <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4 lg:justify-end">
            <button type="submit" disabled={saving || !hodDepartment} className="btn-fintech disabled:opacity-50">
              {saving ? 'Saving...' : editingId ? 'Update Lab' : 'Add Lab'}
            </button>
            {editingId && (
              <button type="button" onClick={resetForm} className="btn-fintech-secondary">
                Cancel
              </button>
            )}
          </div>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={FlaskConical}
          title="No laboratories found"
          message="Add a department laboratory above so lab assistants and schedules can reference it."
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Department laboratories" className="table-shell">
          <table className="min-w-[540px]">
            <caption className="sr-only">Department laboratories</caption>
            <thead>
              <tr>
                <th scope="col">Lab Name</th>
                <th scope="col">Location</th>
                <th scope="col">Registered PCs</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => (
                <tr key={l.id}>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{l.name}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{l.location ?? '-'}</td>
                  <td className="tabular-nums">
                    <span className="badge-neutral">{pcCountsByLab[l.id] ?? 0} PCs</span>
                  </td>
                  <td className="no-print whitespace-nowrap text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => setViewSystemsLab(l)}
                        className="btn-inline-action text-cyan-700 hover:bg-cyan-50 dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>View Systems</span>
                      </button>
                      <button type="button" onClick={() => handleEdit(l)} className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]">
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(l);
                        }}
                        className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Laboratory"
        message={`Are you sure you want to delete laboratory "${deleteTarget?.name ?? ''}"?`}
        confirmLabel="Delete Lab"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />

      <ModalDialog
        open={Boolean(viewSystemsLab)}
        onClose={() => setViewSystemsLab(null)}
        title={`Lab Systems · ${viewSystemsLab?.name ?? ''}`}
        subtitle={
          hodScope && !hodScope.invalid
            ? `${formatHodScopeLabel(hodScope)} · Read-only branch inventory view`
            : undefined
        }
        maxWidthClass="max-w-5xl"
      >
        {viewSystemsLab && (
          <LabSystemsGridPanel
            labId={viewSystemsLab.id}
            labName={viewSystemsLab.name}
            labCode={viewSystemsLab.lab_code}
            labLocation={viewSystemsLab.location}
            branchLabel={hodScope && !hodScope.invalid ? formatHodScopeLabel(hodScope) : undefined}
            mode="readonly"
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

export default HodLabsPage;
