// src/pages/hod/HodClassroomsPage.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { Building2 } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { isValidUuid, sanitizeErrorMessage } from '../../lib/security';
import { fetchBranchesSafe } from '../../lib/adminHelpers';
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
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

interface Classroom {
  id: string;
  name: string;
  capacity: number | null;
  department?: string | null;
  branch_id?: string | null;
}

const HodClassroomsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [rows, setRows] = useState<Classroom[]>([]);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const hodDepartment = hodScope && !hodScope.invalid ? hodScope.branchName : null;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [capacity, setCapacity] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<Classroom | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadClassrooms = useCallback(async () => {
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
      .from('classrooms')
      .select('id,name,capacity,department,branch_id')
      .order('name', { ascending: true });
    if (scope.isGroupHod && allowedIds.length > 0) {
      query = query.in('branch_id', allowedIds);
    } else {
      query = query.ilike('department', scope.branchName ?? '');
      if (scope.branchId && isValidUuid(scope.branchId)) {
        query = query.or(`branch_id.eq.${scope.branchId},branch_id.is.null`);
      }
    }

    const clsRes = await query;

    if (clsRes.error && clsRes.error.message.includes('department')) {
      const fallbackRes = await supabase
        .from('classrooms')
        .select('id,name,capacity')
        .order('name', { ascending: true });
      if (fallbackRes.error) setError(sanitizeErrorMessage(fallbackRes.error, 'Failed to load classrooms.'));
      else {
        setRows((fallbackRes.data as Classroom[]) ?? []);
        setError('Department-scoped classroom fields are not initialized yet. Contact your system administrator.');
      }
    } else if (clsRes.error) {
      setError(sanitizeErrorMessage(clsRes.error, 'Failed to load classrooms.'));
    } else {
      const scoped = ((clsRes.data as any[]) ?? []).filter((r) => matchesHodRecordScope(r, scope, bRes.data));
      setRows(scoped as Classroom[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadClassrooms();
  }, [role, loadClassrooms]);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setCapacity('');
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
      setError('Classroom name is required.');
      return;
    }

    let parsedCapacity: number | null = null;
    if (capacity.trim()) {
      const num = Number(capacity);
      if (!Number.isInteger(num) || num < 1) {
        setError('Classroom capacity must be a positive whole number.');
        return;
      }
      parsedCapacity = num;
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
      capacity: parsedCapacity,
      department: targetBranch.branch_name,
    };

    const res = await mutateWithOptionalScope(
      payload,
      { branchId: targetBranch.id, academicLevel: targetBranch.academic_level },
      async (finalPayload) =>
        editingId
          ? await supabase.from('classrooms').update(finalPayload).eq('id', editingId)
          : await supabase.from('classrooms').insert(finalPayload)
    );
    setSaving(false);

    if (res.error) {
      setError(sanitizeErrorMessage(res.error, editingId ? 'Failed to update classroom.' : 'Failed to add classroom.'));
      return;
    }
    setSuccess(editingId ? 'Classroom updated.' : 'Classroom added.');

    resetForm();
    loadClassrooms();
  };

  const handleEdit = (c: Classroom) => {
    setEditingId(c.id);
    setName(c.name);
    setCapacity(c.capacity != null ? String(c.capacity) : '');
    setSelectedBranchId(c.branch_id ?? '');
    setError(null);
    setSuccess(null);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    setError(null);
    setSuccess(null);
    const { error: delErr } = await supabase.from('classrooms').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete classroom.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Classroom deleted.');
    loadClassrooms();
  };

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Classroom Management"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : undefined
        }
        badge={<span className="badge-amethyst tabular-nums">{rows.length} classrooms</span>}
        backTo="/hod"
        backLabel="Back to Dashboard"
      />

      {!loading && (!hodScope || hodScope.invalid) && (
        <p role="alert" className="alert-error">
          {hodScope?.error || 'Your HOD profile does not have an assigned department. Contact Admin before adding classrooms.'}
        </p>
      )}

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleSubmit} className="no-print card-fintech space-y-4">
        <h2 className="section-title">{editingId ? 'Edit Classroom' : 'Add Classroom'}</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 sm:items-end">
          {hodScope && (
            <LockedHodBranchField
              id="hod-cls-locked-branch"
              scope={hodScope}
              required={Boolean(hodScope.isGroupHod)}
              selectedBranchId={selectedBranchId}
              onBranchChange={hodScope.isGroupHod ? setSelectedBranchId : undefined}
            />
          )}
          <div>
            <label htmlFor="hod-cls-name" className="form-label">Classroom Name *</label>
            <input
              id="hod-cls-name"
              type="text"
              required
              placeholder="e.g. CR-101"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="hod-cls-cap" className="form-label">Capacity</label>
            <input
              id="hod-cls-cap"
              type="number"
              min={1}
              step={1}
              placeholder="e.g. 60"
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              className="w-full"
            />
          </div>
          <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4 lg:justify-end">
            <button type="submit" disabled={saving || !hodDepartment} className="btn-fintech disabled:opacity-50">
              {saving ? 'Saving...' : editingId ? 'Update Classroom' : 'Add Classroom'}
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
          icon={Building2}
          title="No classrooms found"
          message="Add a department classroom above so it can be assigned in timetables."
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Department classrooms" className="table-shell">
          <table className="min-w-[540px]">
            <caption className="sr-only">Department classrooms</caption>
            <thead>
              <tr>
                <th scope="col">Classroom Name</th>
                <th scope="col">Capacity</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{c.name}</td>
                  <td className="tabular-nums text-[#475569] dark:text-[#B8C7E8]">{c.capacity ?? '-'}</td>
                  <td className="no-print whitespace-nowrap text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      <button type="button" onClick={() => handleEdit(c)} className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]">
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(c);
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
        title="Delete Classroom"
        message={`Are you sure you want to delete classroom "${deleteTarget?.name ?? ''}"?`}
        confirmLabel="Delete Classroom"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default HodClassroomsPage;
