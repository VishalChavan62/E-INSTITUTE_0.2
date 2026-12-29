// src/pages/admin/UserEdit.tsx
import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, Save } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { isValidUuid, sanitizeErrorMessage, validateEmail } from '../../lib/security';
import { invokeEdgeWithResilience } from '../../lib/edgeInvokeHelper';
import { invalidateCurrentHodScopeCache } from '../../lib/hodHelpers';
import { invalidateCurrentFacultyContextCache } from '../../lib/facultyHelpers';
import { invalidateCurrentStudentProfileCache } from '../../lib/studentHelpers';
import PageHeader from '../../components/ui/PageHeader';
import { LoadingSkeleton } from '../../components/ui/FeedbackStates';

const ROLES = [
  'ADMIN',
  'HOD',
  'FACULTY',
  'LAB_ASSISTANT',
  'STUDENT',
  'ACTIVITY_COORDINATOR',
  'TIME_TABLE_COORDINATOR',
] as const;

type Role = (typeof ROLES)[number];

const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Administrator',
  HOD: 'Head of Department (HOD)',
  FACULTY: 'Faculty',
  LAB_ASSISTANT: 'Lab Assistant',
  STUDENT: 'Student',
  ACTIVITY_COORDINATOR: 'Activity Coordinator',
  TIME_TABLE_COORDINATOR: 'Timetable Coordinator',
};

const UserEdit: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { role: currentRole, user: currentUser } = React.useContext(AuthContext);

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('STUDENT');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (currentRole !== 'ADMIN' || !id) return;
    if (!isValidUuid(id)) {
      setError('Invalid user identifier.');
      setLoadFailed(true);
      setLoading(false);
      return;
    }
    const loadUser = async () => {
      setLoading(true);
      setLoadFailed(false);
      setError(null);
      const { data, error: fetchError } = await supabase
        .from('profiles')
        .select('id,email,role')
        .eq('id', id)
        .single();

      if (fetchError) {
        setError(sanitizeErrorMessage(fetchError, 'Unable to load user profile.'));
        setLoadFailed(true);
      } else if (data) {
        setEmail(data.email);
        setRole(data.role as Role);
      }
      setLoading(false);
    };
    loadUser();
  }, [currentRole, id]);

  if (currentRole !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const isEditingSelf = Boolean(currentUser?.id && id === currentUser.id);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!id || !isValidUuid(id) || loadFailed) {
      setError('Invalid user identifier.');
      return;
    }

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      setError(emailCheck.error || 'Please provide a valid email address.');
      return;
    }
    if (!ROLES.includes(role)) {
      setError('Invalid role selected.');
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const { data: fnData, error: fnErr } = await invokeEdgeWithResilience(
        () =>
          supabase.functions.invoke('admin-hod-manager', {
            body: {
              action: 'update_user_account',
              targetUserId: id,
              email: emailCheck.value,
              role,
            },
          }),
        { timeoutMs: 15_000, retryable: false, circuitKey: 'admin-hod-manager' }
      );

      const payloadErr = (fnData as { error?: string } | null)?.error;
      if (fnErr || payloadErr) {
        let message = payloadErr || sanitizeErrorMessage(fnErr, 'Failed to update user account.');
        const ctxResp = (fnErr as { context?: Response } | null)?.context;
        if (ctxResp && typeof ctxResp.clone === 'function') {
          try {
            const parsed = await ctxResp.clone().json();
            if (parsed?.error) message = sanitizeErrorMessage(String(parsed.error), message);
          } catch {
            // Keep default sanitized error
          }
        }
        setError(message);
        return;
      }

      invalidateCurrentHodScopeCache();
      invalidateCurrentFacultyContextCache();
      invalidateCurrentStudentProfileCache();
      navigate('/admin/users');
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Failed to communicate with user management service.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Edit User"
        backTo="/admin/users"
        backLabel="Back to Users"
      />
      {loading ? (
        <div className="max-w-lg">
          <LoadingSkeleton rows={3} />
        </div>
      ) : loadFailed ? (
        <div role="alert" className="alert-error max-w-lg">
          {error || 'User profile not found.'}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="card-fintech max-w-lg space-y-4" noValidate>
          {error && <div role="alert" className="alert-error text-xs sm:text-sm">{error}</div>}
          {isEditingSelf && role !== 'ADMIN' && (
            <div role="alert" className="alert-warn flex items-start gap-2 text-xs">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Warning: changing your own role away from Administrator will remove your access to Admin routes.</span>
            </div>
          )}
          <div>
            <label htmlFor="edit-user-email" className="form-label">
              Institutional Email <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
            </label>
            <input
              id="edit-user-email"
              type="email"
              required
              maxLength={254}
              placeholder="user@institute.edu"
              className="w-full"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="edit-user-role" className="form-label">
              Institutional Role <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
            </label>
            <select
              id="edit-user-role"
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className="w-full"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => navigate('/admin/users')}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn-fintech text-xs sm:text-sm">
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Saving…' : 'Save Changes'}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

export default UserEdit;
