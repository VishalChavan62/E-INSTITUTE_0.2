// src/pages/admin/HodForm.tsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Eye, EyeOff, UserCog } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { provisionAdminHodAccount } from '../../lib/adminProvisioning';
import {
  isValidUuid,
  sanitizeErrorMessage,
  sanitizeText,
  validateEmail,
  validatePersonName,
  validateStrongPassword,
} from '../../lib/security';
import PasswordStrengthMeter from '../../components/common/PasswordStrengthMeter';
import PageHeader from '../../components/ui/PageHeader';
import { LoadingSkeleton } from '../../components/ui/FeedbackStates';
import {
  AcademicLevel,
  AccountStatus,
  AdminHodRow,
  BranchRow,
  fetchBranchesSafe,
  fetchHodsSafe,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { invalidateCurrentHodScopeCache } from '../../lib/hodHelpers';

interface DeshGroupMeta {
  groupId: string;
  groupCode: string;
  firstYearOnly: boolean;
  maxSemester: number;
  branchCount: number;
  dipCount: number;
  degCount: number;
  hasDipDesh: boolean;
  activeHolderNames: string[];
}

const HodForm: React.FC = () => {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { role } = React.useContext(AuthContext);
  const isEditing = Boolean(id);

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [existingHods, setExistingHods] = useState<AdminHodRow[]>([]);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [academicLevel, setAcademicLevel] = useState<AcademicLevel>('DIPLOMA');
  const [branchId, setBranchId] = useState('');
  const [assignmentMode, setAssignmentMode] = useState<'SINGLE_BRANCH' | 'DESH_GROUP'>('SINGLE_BRANCH');
  const [deshGroupInfo, setDeshGroupInfo] = useState<DeshGroupMeta | null>(null);
  const [isGroupHod, setIsGroupHod] = useState(false);
  const [groupLabel, setGroupLabel] = useState<string | null>(null);
  const [accountStatus, setAccountStatus] = useState<AccountStatus>('ACTIVE');

  // Password Creation Workflow (Create Mode Only)
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(true);
  const [replaceExistingHod, setReplaceExistingHod] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const redirectTimerRef = useRef<number | null>(null);
  const submitLockRef = useRef(false);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== null) window.clearTimeout(redirectTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (role !== 'ADMIN') return;
    let cancelled = false;
    const init = async () => {
      setLoading(true);
      setLoadFailed(false);
      if (id && !isValidUuid(id)) {
        setError('Invalid HOD identifier.');
        setLoadFailed(true);
        setLoading(false);
        return;
      }

      const [bRes, hRes, grpMetaRes] = await Promise.all([
        fetchBranchesSafe(),
        fetchHodsSafe(),
        supabase
          .from('department_groups')
          .select('id,group_code,first_year_only,max_semester,status')
          .eq('group_code', 'DESH')
          .eq('status', 'ACTIVE')
          .maybeSingle(),
      ]);
      if (cancelled) return;
      if (bRes.error || hRes.error) {
        setError(bRes.error || hRes.error || 'Failed to load HOD metadata.');
      }
      setBranches(bRes.data);
      setExistingHods(hRes.data);

      if (!grpMetaRes.error && grpMetaRes.data?.id) {
        const gRow = grpMetaRes.data;
        const [dgbRes, holderRes] = await Promise.all([
          supabase.from('department_group_branches').select('branch_id').eq('group_id', gRow.id),
          supabase.from('hod_department_groups').select('hod_id').eq('group_id', gRow.id).eq('is_active', true),
        ]);
        if (cancelled) return;
        if (dgbRes.error || holderRes.error) {
          setError(sanitizeErrorMessage(dgbRes.error || holderRes.error, 'Failed to load DESH group details.'));
        }
        const branchById = new Map(bRes.data.map((b) => [b.id, b]));
        const mappedBranches = (dgbRes.data ?? [])
          .map((r: any) => branchById.get(r.branch_id))
          .filter((b): b is BranchRow => Boolean(b && b.status === 'ACTIVE'));
        const hodNameById = new Map(
          hRes.data
            .filter((h) => (h.account_status ?? 'ACTIVE') === 'ACTIVE')
            .map((h) => [h.id, h.name])
        );
        setDeshGroupInfo({
          groupId: String(gRow.id),
          groupCode: String(gRow.group_code),
          firstYearOnly: Boolean(gRow.first_year_only),
          maxSemester: Number(gRow.max_semester ?? 2) || 2,
          branchCount: mappedBranches.length,
          dipCount: mappedBranches.filter((b) => b.academic_level === 'DIPLOMA').length,
          degCount: mappedBranches.filter((b) => b.academic_level === 'DEGREE').length,
          hasDipDesh: mappedBranches.some((b) => String(b.branch_code ?? '').toUpperCase() === 'DIP-DESH'),
          activeHolderNames: (holderRes.data ?? [])
            .map((r: any) => hodNameById.get(r.hod_id))
            .filter((n): n is string => Boolean(n)),
        });
      } else {
        setDeshGroupInfo(null);
      }

      if (id) {
        const target = hRes.data.find((h) => h.id === id);
        if (target) {
          setFullName(target.name);
          setEmail(target.email);
          setEmployeeId(target.employee_id ?? '');
          setAccountStatus(target.account_status === 'DISABLED' ? 'DISABLED' : 'ACTIVE');
          let activeGroupCode: string | null = null;
          if (!target.branch_id) {
            const grpRes = await supabase
              .from('hod_department_groups')
              .select('group_id')
              .eq('hod_id', target.id)
              .eq('is_active', true)
              .order('assigned_at', { ascending: true })
              .limit(1);
            if (cancelled) return;
            if (grpRes.error) {
              setError(sanitizeErrorMessage(grpRes.error, 'Failed to verify HOD group assignment.'));
            }
            const gId = !grpRes.error && grpRes.data?.[0]?.group_id;
            if (gId) {
              const gMeta = await supabase
                .from('department_groups')
                .select('group_code,first_year_only,max_semester')
                .eq('id', gId)
                .maybeSingle();
              if (cancelled) return;
              activeGroupCode = gMeta.data?.group_code ? String(gMeta.data.group_code) : 'DESH';
              setIsGroupHod(true);
              setGroupLabel(
                gMeta.data?.first_year_only
                  ? `${activeGroupCode} Group (FY · Sem 1–${gMeta.data.max_semester ?? 2})`
                  : `${activeGroupCode} Group`
              );
              setBranchId('');
            }
          }
          if (!activeGroupCode) {
            setIsGroupHod(false);
            setGroupLabel(null);
            const matched = resolveRecordBranch(
              { branch_id: target.branch_id, academic_level: target.academic_level, branchName: target.department },
              bRes.data
            );
            if (matched) {
              setAcademicLevel(matched.academic_level);
              setBranchId(matched.id);
            } else if (target.academic_level) {
              setAcademicLevel(target.academic_level);
            }
          }
        } else {
          setError('HOD record not found.');
          setLoadFailed(true);
        }
      }
      setLoading(false);
    };
    init();
    return () => {
      cancelled = true;
    };
  }, [id, role]);

  const branchesForLevel = useMemo(
    () => branches.filter((b) => b.academic_level === academicLevel && b.status === 'ACTIVE'),
    [branches, academicLevel]
  );

  const conflictingActiveHod = useMemo(() => {
    if (!branchId || accountStatus !== 'ACTIVE') return null;
    return (
      existingHods.find(
        (h) =>
          h.id !== id &&
          (h.account_status ?? 'ACTIVE') === 'ACTIVE' &&
          h.branch_id === branchId
      ) ?? null
    );
  }, [branchId, accountStatus, existingHods, id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || saving || redirecting || loadFailed) return;
    submitLockRef.current = true;
    try {
      setError(null);
      setNotice(null);

      const nameCheck = validatePersonName(fullName, 'HOD full name');
      if (!nameCheck.valid) {
        setError(nameCheck.error || 'Full name is required.');
        return;
      }

      const emailCheck = validateEmail(email);
      if (!emailCheck.valid) {
        setError(emailCheck.error || 'Valid institutional email is required.');
        return;
      }

      const creatingGroupHod = !isEditing && assignmentMode === 'DESH_GROUP';
      if (creatingGroupHod) {
        if (!deshGroupInfo || deshGroupInfo.branchCount === 0) {
          setError('DESH Department Group is not configured or has no active branches. Apply Migrations 047–049 first.');
          return;
        }
        if (deshGroupInfo.hasDipDesh) {
          setError('Security block: legacy DIP-DESH branch must not be mapped inside DESH Group.');
          return;
        }
      } else if (!isGroupHod && !branchId) {
        setError('Please select a branch for this HOD.');
        return;
      }

      if (!creatingGroupHod && conflictingActiveHod && !replaceExistingHod) {
        setError(
          `Selected branch already has active HOD "${conflictingActiveHod.name}". Confirm branch replacement below before saving.`
        );
        return;
      }

      if (!isEditing) {
        const pwCheck = validateStrongPassword(password, emailCheck.value);
        if (!pwCheck.valid) {
          setError(pwCheck.error || 'Please choose a stronger initial password.');
          return;
        }
        if (password !== confirmPassword) {
          setError('Confirm Password does not match Initial Password.');
          return;
        }

        const duplicateHod = existingHods.some(
          (h) => h.email.trim().toLowerCase() === emailCheck.value
        );
        if (duplicateHod) {
          setError(`An HOD record with email "${emailCheck.value}" already exists.`);
          return;
        }

        const selectedBranch = creatingGroupHod ? null : (branches.find((b) => b.id === branchId) ?? null);
        setSaving(true);
        try {
          const res = await provisionAdminHodAccount({
            name: nameCheck.value,
            email: emailCheck.value,
            password,
            employeeId: sanitizeText(employeeId, 40) || null,
            branchId: creatingGroupHod ? null : (branchId || null),
            branchName: creatingGroupHod ? null : (selectedBranch?.branch_name ?? null),
            groupCode: creatingGroupHod ? deshGroupInfo!.groupCode : null,
            accountStatus,
            replaceExisting: creatingGroupHod ? false : replaceExistingHod,
            mustChangePassword,
          });

          if (!res.ok) {
            if (res.clearPasswords) {
              setPassword('');
              setConfirmPassword('');
            }
            setError(res.error || 'Unable to provision HOD account.');
            return;
          }

          setPassword('');
          setConfirmPassword('');
          invalidateCurrentHodScopeCache();
          setNotice(
            creatingGroupHod
              ? `Successfully provisioned DESH Group HOD "${nameCheck.value}" (${deshGroupInfo!.branchCount} branches · FY Sem 1–${deshGroupInfo!.maxSemester}). Navigating to HOD list…`
              : `Successfully provisioned HOD account for "${nameCheck.value}". Navigating to HOD list…`
          );
          setRedirecting(true);
          redirectTimerRef.current = window.setTimeout(() => navigate('/admin/hods'), 700);
        } finally {
          setSaving(false);
        }
        return;
      }

      // EDIT WORKFLOW
      setSaving(true);
      const { error: updErr } = await supabase
        .from('hods')
        .update({
          name: nameCheck.value,
          employee_id: sanitizeText(employeeId, 40) || null,
        })
        .eq('id', id!);

      if (updErr) {
        setError(sanitizeErrorMessage(updErr, 'Unable to update HOD details.'));
        setSaving(false);
        return;
      }

      if (!isGroupHod && branchId) {
        const { error: assignErr } = await supabase.rpc('admin_assign_hod_branch', {
          p_hod_id: id!,
          p_new_branch_id: branchId,
          p_replace_existing: replaceExistingHod,
          p_notes: 'Updated via Edit HOD form',
        });
        if (assignErr) {
          setError(`HOD name/employee ID were saved, but branch reassignment failed: ${sanitizeErrorMessage(assignErr, 'Please retry branch assignment from HOD List.')}`);
          setSaving(false);
          return;
        }
      }

      invalidateCurrentHodScopeCache();
      setSaving(false);
      navigate('/admin/hods');
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title={isEditing ? 'Edit HOD' : 'Add HOD'}
        backTo="/admin/hods"
        backLabel="Back to HOD List"
      />

      {error && <div role="alert" className="alert-error max-w-2xl">{error}</div>}
      {notice && <div role="status" className="alert-success max-w-2xl">{notice}</div>}

      {loading ? (
        <div className="max-w-2xl">
          <LoadingSkeleton rows={5} />
        </div>
      ) : loadFailed ? (
        <div role="alert" className="alert-error max-w-2xl">
          {error || 'Unable to load the requested HOD record.'}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="card-fintech max-w-2xl space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="hod-name" className="form-label">
                Full Name <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="hod-name"
                type="text"
                required
                maxLength={100}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Dr. Anjali Sharma"
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="hod-email" className="form-label">
                Institutional Email Address <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="hod-email"
                type="email"
                required
                disabled={isEditing}
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="hod.department@institute.edu"
                className="w-full disabled:opacity-60"
              />
              {isEditing && (
                <p className="mt-1 text-[11px] text-[#64748B] dark:text-[#8294BC]">
                  Login email cannot be changed here.
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="hod-empid" className="form-label">Employee ID (Optional)</label>
              <input
                id="hod-empid"
                type="text"
                maxLength={40}
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                placeholder="e.g. HOD-204"
                className="w-full"
              />
            </div>

            {isGroupHod ? (
              <div className="sm:col-span-2">
                <label className="form-label">Department Group Scope</label>
                <input
                  type="text"
                  readOnly
                  value={`${groupLabel || 'DESH Group'} — manage group assignment from HOD List`}
                  className="w-full cursor-not-allowed bg-[#EFF6FF]/60 font-semibold text-[#1D4ED8] dark:bg-[#172554] dark:text-[#00E5FF]"
                />
              </div>
            ) : !isEditing && assignmentMode === 'DESH_GROUP' ? (
              <div className="sm:col-span-2 space-y-2">
                <label htmlFor="hod-assignment-mode" className="form-label">
                  Assignment Scope <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                </label>
                <select
                  id="hod-assignment-mode"
                  value={assignmentMode}
                  onChange={(e) => {
                    const next = e.target.value as 'SINGLE_BRANCH' | 'DESH_GROUP';
                    setAssignmentMode(next);
                    if (next === 'DESH_GROUP') {
                      setBranchId('');
                      setReplaceExistingHod(false);
                    }
                  }}
                  className="w-full"
                >
                  <option value="SINGLE_BRANCH">Single Branch HOD</option>
                  <option value="DESH_GROUP">
                    {deshGroupInfo
                      ? `DESH Group (${deshGroupInfo.branchCount} Branches · FY Sem 1–${deshGroupInfo.maxSemester})`
                      : 'DESH Department Group (Unavailable)'}
                  </option>
                </select>
                {deshGroupInfo ? (
                  <p className="text-[11px] text-[#475569] dark:text-[#B8C7E8]">
                    Covers {deshGroupInfo.dipCount} Diploma + {deshGroupInfo.degCount} Degree branches · Semesters 1–{deshGroupInfo.maxSemester} (FY) only · DIP-DESH excluded.
                  </p>
                ) : (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400">
                    DESH Group is unavailable until Migrations 047–049 are applied.
                  </p>
                )}
              </div>
            ) : (
              <>
                {!isEditing && (
                  <div className="sm:col-span-3">
                    <label htmlFor="hod-assignment-mode" className="form-label">Assignment Scope</label>
                    <select
                      id="hod-assignment-mode"
                      value={assignmentMode}
                      onChange={(e) => {
                        const next = e.target.value as 'SINGLE_BRANCH' | 'DESH_GROUP';
                        setAssignmentMode(next);
                        if (next === 'DESH_GROUP') {
                          setBranchId('');
                          setReplaceExistingHod(false);
                        }
                      }}
                      className="w-full sm:max-w-xs"
                    >
                      <option value="SINGLE_BRANCH">Single Branch HOD</option>
                      <option value="DESH_GROUP">
                        {deshGroupInfo
                          ? `DESH Group (${deshGroupInfo.branchCount} Branches · FY Sem 1–${deshGroupInfo.maxSemester})`
                          : 'DESH Department Group (Unavailable)'}
                      </option>
                    </select>
                  </div>
                )}

                <div>
                  <label htmlFor="hod-level" className="form-label">
                    Academic Level <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                  </label>
                  <select
                    id="hod-level"
                    value={academicLevel}
                    onChange={(e) => {
                      setAcademicLevel(e.target.value as AcademicLevel);
                      setBranchId('');
                      setReplaceExistingHod(false);
                    }}
                    className="w-full"
                  >
                    <option value="DIPLOMA">Diploma</option>
                    <option value="DEGREE">Degree</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="hod-branch" className="form-label">
                    Branch Ownership {branchesForLevel.length > 0 && <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>}
                  </label>
                  <select
                    id="hod-branch"
                    value={branchId}
                    onChange={(e) => {
                      setBranchId(e.target.value);
                      setReplaceExistingHod(false);
                    }}
                    className="w-full"
                    required={branchesForLevel.length > 0}
                  >
                    <option value="">
                      {branchesForLevel.length === 0 ? `No active ${academicLevel} branches` : `Select ${academicLevel} Branch`}
                    </option>
                    {branchesForLevel.map((b) => {
                      const holder = existingHods.find(
                        (h) => h.id !== id && (h.account_status ?? 'ACTIVE') === 'ACTIVE' && h.branch_id === b.id
                      );
                      return (
                        <option key={b.id} value={b.id}>
                          {b.branch_name} ({b.branch_code}){holder ? ` — Active: ${holder.name}` : ' — Open'}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </>
            )}
          </div>

          {!isEditing && assignmentMode === 'DESH_GROUP' && deshGroupInfo && deshGroupInfo.activeHolderNames.length > 0 && (
            <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/40 dark:text-amber-200">
              <strong>Existing DESH Group HOD(s):</strong> {deshGroupInfo.activeHolderNames.join(', ')}. New account will coexist under the same FY Sem 1–{deshGroupInfo.maxSemester} group scope without overwriting branch HODs.
            </div>
          )}

          {conflictingActiveHod && (
            <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/40 dark:text-amber-200">
              <div>
                <strong>Active HOD Conflict:</strong> <strong>{conflictingActiveHod.name}</strong> is currently assigned to this branch.
              </div>
              <label className="flex items-center gap-2 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={replaceExistingHod}
                  onChange={(e) => setReplaceExistingHod(e.target.checked)}
                />
                <span>Reassign branch ownership from {conflictingActiveHod.name} to this HOD</span>
              </label>
            </div>
          )}

          {!isEditing && (
            <>
              <div className="border-t border-[#CBD5E1] pt-4 dark:border-[#3B82F6]/20 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="hod-pw" className="form-label">
                    Initial Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="hod-pw"
                      type={showPassword ? 'text' : 'password'}
                      required
                      maxLength={128}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="Strong initial password"
                      className="w-full !pr-11"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((s) => !s)}
                      aria-pressed={showPassword}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-1 flex w-10 items-center justify-center rounded-lg text-[#64748B] hover:text-[#1D4ED8] dark:text-[#8294BC] dark:hover:text-[#00E5FF]"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </div>
                  <PasswordStrengthMeter password={password} email={email} />
                </div>

                <div>
                  <label htmlFor="hod-pw-confirm" className="form-label">
                    Confirm Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                  </label>
                  <input
                    id="hod-pw-confirm"
                    type={showPassword ? 'text' : 'password'}
                    required
                    maxLength={128}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    placeholder="Re-enter initial password"
                    className="w-full"
                  />

                  <div className="mt-4">
                    <label htmlFor="hod-status" className="form-label">Account Status</label>
                    <select
                      id="hod-status"
                      value={accountStatus}
                      onChange={(e) => setAccountStatus(e.target.value as AccountStatus)}
                      className="w-full"
                    >
                      <option value="ACTIVE">Active (Enabled Immediately)</option>
                      <option value="DISABLED">Disabled (Created Locked)</option>
                    </select>
                  </div>
                </div>
              </div>

              <label className="flex items-center gap-2.5 rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] px-3.5 py-3 text-xs font-semibold text-[#0B122C] dark:border-[#3B82F6]/20 dark:bg-[#111B40] dark:text-[#F4F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={mustChangePassword}
                  onChange={(e) => setMustChangePassword(e.target.checked)}
                />
                <span>Require HOD to set a personal password on first login (recommended)</span>
              </label>
            </>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <div className="flex gap-2.5">
              <button
                type="button"
                disabled={saving || redirecting}
                onClick={() => navigate('/admin/hods')}
                className="btn-fintech-secondary text-xs sm:text-sm"
              >
                Cancel
              </button>
              <button type="submit" disabled={saving || redirecting} className="btn-fintech text-xs sm:text-sm">
                <UserCog className="h-4 w-4" aria-hidden="true" />
                <span>{saving ? 'Provisioning…' : isEditing ? 'Save HOD Changes' : 'Create HOD Account'}</span>
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
};

export default HodForm;
