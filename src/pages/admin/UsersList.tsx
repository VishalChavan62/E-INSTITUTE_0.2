// src/pages/admin/UsersList.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabaseClient';
import { Link, useNavigate } from 'react-router-dom';
import { Edit2, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import { formatPostgrestFilterValue, isValidUuid, sanitizeErrorMessage } from '../../lib/security';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import { fetchAllPages, isMissingColumnError } from '../../lib/adminHelpers';
import { invalidateCurrentHodScopeCache } from '../../lib/hodHelpers';
import { invalidateCurrentFacultyContextCache } from '../../lib/facultyHelpers';
import { invalidateCurrentStudentProfileCache } from '../../lib/studentHelpers';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import ConfirmDialog from '../../components/ui/ConfirmDialog';

type UserProfile = {
  id: string;
  email: string;
  role: string;
  account_status?: string | null;
  last_login_at?: string | null;
};

const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Administrator',
  HOD: 'Head of Department',
  FACULTY: 'Faculty',
  LAB_ASSISTANT: 'Lab Assistant',
  STUDENT: 'Student',
  ACTIVITY_COORDINATOR: 'Activity Coordinator',
  TIME_TABLE_COORDINATOR: 'Timetable Coordinator',
  PARENT: 'Parent',
};

const UsersList: React.FC = () => {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 180);
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [deleteTarget, setDeleteTarget] = useState<UserProfile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const { role, user: currentUser } = React.useContext(AuthContext);
  const { confirm } = useFeedback();
  const navigate = useNavigate();

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    let { data, error: fetchErr } = await fetchAllPages<UserProfile>((from, to) =>
      supabase
        .from('profiles')
        .select('id,email,role,account_status,last_login_at')
        .order('email')
        .order('id')
        .range(from, to)
    );
    if (fetchErr && isMissingColumnError(fetchErr)) {
      const legacy = await fetchAllPages<UserProfile>((from, to) =>
        supabase.from('profiles').select('id,email,role').order('email').order('id').range(from, to)
      );
      data = legacy.data;
      fetchErr = legacy.error;
    }
    if (fetchErr) setError(sanitizeErrorMessage(fetchErr, 'Failed to load users.'));
    else setUsers(data ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ADMIN') fetchUsers();
  }, [role, fetchUsers]);

  const roleOptions = useMemo(() => [...new Set(users.map((u) => u.role).filter(Boolean))].sort(), [users]);

  const filteredUsers = useMemo(() => {
    const q = debouncedSearchTerm.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
      if (q) {
        const label = (ROLE_LABELS[u.role] || '').toLowerCase();
        if (!u.email.toLowerCase().includes(q) && !u.role.toLowerCase().includes(q) && !label.includes(q)) return false;
      }
      return true;
    });
  }, [users, debouncedSearchTerm, roleFilter]);

  const handleRequestDelete = (target: UserProfile) => {
    setError(null);
    setSuccess(null);
    if (currentUser?.id === target.id) {
      setError('Self-deletion blocked: you cannot delete your own active administrator account.');
      return;
    }
    setDeleteTarget(target);
  };

  const handleToggleAccountStatus = async (target: UserProfile) => {
    if (togglingId) return;
    setError(null);
    setSuccess(null);
    if (!isValidUuid(target.id)) {
      setError('Invalid user identifier.');
      return;
    }
    if (currentUser?.id === target.id) {
      setError('You cannot disable your own active administrator account.');
      return;
    }
    const cur = String(target.account_status ?? 'ACTIVE').trim().toUpperCase();
    const nextStatus = cur === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    const actionWord = nextStatus === 'ACTIVE' ? 'Activate' : 'Disable';
    const ok = await confirm({
      title: `${actionWord} Account`,
      message: `${actionWord} portal access for "${target.email}"?`,
      confirmLabel: actionWord,
      variant: nextStatus === 'DISABLED' ? 'warning' : 'primary',
    });
    if (!ok) return;

    setTogglingId(target.id);
    try {
      const { error: updErr } = await supabase
        .from('profiles')
        .update({ account_status: nextStatus })
        .eq('id', target.id);
      if (updErr) {
        setError(sanitizeErrorMessage(updErr, 'Failed to update account status.'));
        return;
      }
      let syncWarning: string | null = null;
      const safeTargetEmail = target.email ? formatPostgrestFilterValue(target.email) : '';
      if (target.role === 'HOD') {
        const { error: hErr } = await supabase
          .from('hods')
          .update({ account_status: nextStatus })
          .or(safeTargetEmail ? `user_id.eq.${target.id},email.ilike.${safeTargetEmail}` : `user_id.eq.${target.id}`);
        if (hErr) syncWarning = sanitizeErrorMessage(hErr, 'HOD directory status sync failed.');
        invalidateCurrentHodScopeCache();
      } else if (target.role === 'FACULTY' || target.role === 'LAB_ASSISTANT') {
        const staffStat = nextStatus === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';
        const { error: fErr } = await supabase
          .from('faculty')
          .update({ account_status: staffStat })
          .or(safeTargetEmail ? `id.eq.${target.id},email.ilike.${safeTargetEmail}` : `id.eq.${target.id}`);
        if (fErr) syncWarning = sanitizeErrorMessage(fErr, 'Faculty directory status sync failed.');
        invalidateCurrentFacultyContextCache();
      } else if (target.role === 'STUDENT') {
        invalidateCurrentStudentProfileCache();
      }
      if (syncWarning) {
        setError(`Account status updated, but directory sync reported an issue: ${syncWarning}`);
      } else {
        setSuccess(`${target.email} is now ${nextStatus === 'ACTIVE' ? 'Active' : 'Disabled'}.`);
      }
      await fetchUsers();
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (deleting || !deleteTarget) return;
    setDeleting(true);
    setError(null);
    const { error: delErr } = await supabase.from('profiles').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setError(sanitizeErrorMessage(delErr, 'Failed to delete user profile.'));
      setDeleteTarget(null);
      return;
    }
    let syncWarning: string | null = null;
    const safeDeleteEmail = deleteTarget.email ? formatPostgrestFilterValue(deleteTarget.email) : '';
    if (deleteTarget.role === 'HOD') {
      const { error: hErr } = await supabase
        .from('hods')
        .update({ account_status: 'DISABLED' })
        .or(safeDeleteEmail ? `user_id.eq.${deleteTarget.id},email.ilike.${safeDeleteEmail}` : `user_id.eq.${deleteTarget.id}`);
      if (hErr) syncWarning = sanitizeErrorMessage(hErr, 'HOD directory deactivation failed.');
      invalidateCurrentHodScopeCache();
    } else if (deleteTarget.role === 'FACULTY' || deleteTarget.role === 'LAB_ASSISTANT') {
      const { error: fErr } = await supabase
        .from('faculty')
        .update({ account_status: 'INACTIVE' })
        .or(safeDeleteEmail ? `id.eq.${deleteTarget.id},email.ilike.${safeDeleteEmail}` : `id.eq.${deleteTarget.id}`);
      if (fErr) syncWarning = sanitizeErrorMessage(fErr, 'Faculty directory deactivation failed.');
      invalidateCurrentFacultyContextCache();
    } else if (deleteTarget.role === 'STUDENT') {
      invalidateCurrentStudentProfileCache();
    }
    const deletedEmail = deleteTarget.email;
    setDeleteTarget(null);
    if (syncWarning) {
      setError(`Removed portal profile for "${deletedEmail}", but directory sync failed: ${syncWarning}`);
    } else {
      setSuccess(`Removed portal access profile for "${deletedEmail}".`);
    }
    await fetchUsers();
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="User Management"
        backTo="/admin"
        actions={
          <>
            <button type="button" onClick={fetchUsers} className="btn-fintech-secondary text-xs sm:text-sm">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button type="button" onClick={() => navigate('/admin/users/create')} className="btn-fintech text-xs sm:text-sm">
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add User</span>
            </button>
          </>
        }
      />

      {error && <div role="alert" className="alert-error">{error}</div>}
      {success && <div role="status" className="alert-success">{success}</div>}

      {!loading && users.length > 0 && (
        <div className="no-print card-fintech !p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="user-search" className="form-label">Search Email or Role</label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
                <input
                  id="user-search"
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search user email..."
                  className="w-full !pl-9"
                />
              </div>
            </div>
            <div>
              <label htmlFor="user-role-filter" className="form-label">Role Filter</label>
              <select
                id="user-role-filter"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="w-full"
              >
                <option value="ALL">All Roles</option>
                {roleOptions.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r] || r}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filteredUsers.length === 0 ? (
        <EmptyState
          title={users.length === 0 ? 'No user accounts found' : 'No matching users'}
          message={
            users.length === 0
              ? 'Create the first institutional user account to get started.'
              : 'Try clearing your search or role filter.'
          }
          action={
            users.length === 0 ? (
              <button type="button" onClick={() => navigate('/admin/users/create')} className="btn-fintech text-xs">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add User</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setRoleFilter('ALL');
                }}
                className="btn-fintech-secondary text-xs"
              >
                Reset Filters
              </button>
            )
          }
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Users table" className="table-shell">
          <table className="min-w-[560px]">
            <caption className="sr-only">Institutional User Accounts and Roles</caption>
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Last Login</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((u) => {
                const isDisabled = ['DISABLED', 'INACTIVE'].includes(
                  String(u.account_status ?? 'ACTIVE').trim().toUpperCase()
                );
                return (
                  <tr key={u.id}>
                    <td className="font-semibold">
                      <span>{u.email}</span>
                      {currentUser?.id === u.id && (
                        <span className="ml-2 badge-neutral text-[11px]">You</span>
                      )}
                    </td>
                    <td>
                      <span className="badge-amethyst">
                        {ROLE_LABELS[u.role] || u.role}
                      </span>
                    </td>
                    <td>
                      <span className={isDisabled ? 'badge-rose' : 'badge-green'}>
                        {isDisabled ? 'Disabled' : 'Active'}
                      </span>
                    </td>
                    <td className="text-xs text-[#475569] dark:text-[#B8C7E8] whitespace-nowrap">
                      {u.last_login_at ? new Date(u.last_login_at).toLocaleDateString() : 'Never'}
                    </td>
                    <td className="no-print whitespace-nowrap text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleToggleAccountStatus(u)}
                          disabled={currentUser?.id === u.id || togglingId !== null}
                          className="btn-inline-action text-[#1D4ED8] hover:bg-[#EFF6FF] disabled:opacity-40 disabled:cursor-not-allowed dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                        >
                          <span>{togglingId === u.id ? 'Updating…' : isDisabled ? 'Activate' : 'Disable'}</span>
                        </button>
                        <Link
                          to={`/admin/users/edit/${u.id}`}
                          aria-label={`Edit ${u.email}`}
                          className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                        >
                          <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </Link>
                        <button
                          type="button"
                          onClick={() => handleRequestDelete(u)}
                          aria-label={`Delete ${u.email}`}
                          disabled={currentUser?.id === u.id}
                          className="btn-inline-action text-rose-700 hover:bg-rose-50 disabled:opacity-40 disabled:cursor-not-allowed dark:text-rose-400 dark:hover:bg-rose-950/40"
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
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        title="Delete User Profile"
        message={`Are you sure you want to delete the profile for "${deleteTarget?.email ?? ''}"?`}
        confirmLabel="Delete Profile"
        loading={deleting}
        variant="danger"
      />
    </div>
  );
};

export default UsersList;
