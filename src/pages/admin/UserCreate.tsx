// src/pages/admin/UserCreate.tsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { Eye, EyeOff, Info, UserPlus } from 'lucide-react';
import PasswordStrengthMeter from '../../components/common/PasswordStrengthMeter';
import PageHeader from '../../components/ui/PageHeader';
import { supabase } from '../../lib/supabaseClient';
import {
  escapeLikePattern,
  sanitizeErrorMessage,
  sanitizeText,
  validateEmail,
  validatePersonName,
  validateStrongPassword,
} from '../../lib/security';
import {
  AcademicLevel,
  assignFacultyBranches,
  BranchRow,
  fetchBranchesSafe,
  isMissingColumnError,
} from '../../lib/adminHelpers';
import { provisionAdminHodAccount, provisionAdminUserAccount } from '../../lib/adminProvisioning';
import { invalidateCurrentHodScopeCache } from '../../lib/hodHelpers';
import { invalidateCurrentFacultyContextCache } from '../../lib/facultyHelpers';
import {
  assignExistingFacultyToBranches,
  ExistingFacultyLookup,
  getFacultyBranchConflictError,
  lookupExistingStaffByEmail,
} from '../../lib/staffProvisioning';

const VALID_ROLES = [
  'ADMIN',
  'HOD',
  'FACULTY',
  'LAB_ASSISTANT',
  'STUDENT',
  'ACTIVITY_COORDINATOR',
  'TIME_TABLE_COORDINATOR',
] as const;

type Role = (typeof VALID_ROLES)[number];

const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Administrator',
  HOD: 'Head of Department (HOD)',
  FACULTY: 'Faculty',
  LAB_ASSISTANT: 'Lab Assistant',
  STUDENT: 'Student',
  ACTIVITY_COORDINATOR: 'Activity Coordinator',
  TIME_TABLE_COORDINATOR: 'Timetable Coordinator',
};

const UserCreate: React.FC = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<Role>('STUDENT');
  const [fullName, setFullName] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [academicLevel, setAcademicLevel] = useState<AcademicLevel>('DIPLOMA');
  const [branchId, setBranchId] = useState('');
  const [hodAssignmentMode, setHodAssignmentMode] = useState<'SINGLE_BRANCH' | 'DESH_GROUP'>('SINGLE_BRANCH');
  const [deshGroupInfo, setDeshGroupInfo] = useState<{
    groupCode: string;
    branchCount: number;
    dipCount: number;
    degCount: number;
    maxSemester: number;
    hasDipDesh: boolean;
  } | null>(null);
  const [facultyBranchIds, setFacultyBranchIds] = useState<string[]>([]);
  const [facultyPrimaryBranchId, setFacultyPrimaryBranchId] = useState('');
  const [existingFacultyMatch, setExistingFacultyMatch] = useState<ExistingFacultyLookup | null>(null);
  const [replaceExistingHod, setReplaceExistingHod] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const redirectTimerRef = useRef<number | null>(null);
  const submitLockRef = useRef(false);
  const navigate = useNavigate();
  const { role: currentRole } = React.useContext(AuthContext);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== null) window.clearTimeout(redirectTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (currentRole !== 'ADMIN') return;
    let cancelled = false;
    Promise.all([
      fetchBranchesSafe(),
      supabase
        .from('department_groups')
        .select('id,group_code,max_semester,status')
        .eq('group_code', 'DESH')
        .eq('status', 'ACTIVE')
        .maybeSingle(),
    ]).then(async ([res, grpRes]) => {
      if (cancelled) return;
      if (res.error) {
        setError(res.error);
      }
      setBranches(res.data);
      if (!grpRes.error && grpRes.data?.id) {
        const dgbRes = await supabase
          .from('department_group_branches')
          .select('branch_id')
          .eq('group_id', grpRes.data.id);
        if (cancelled) return;
        if (dgbRes.error) {
          setError(sanitizeErrorMessage(dgbRes.error, 'Failed to load DESH group branches.'));
        }
        const byId = new Map(res.data.map((b) => [b.id, b]));
        const mapped = (dgbRes.data ?? [])
          .map((r: any) => byId.get(r.branch_id))
          .filter((b): b is BranchRow => Boolean(b && b.status === 'ACTIVE'));
        setDeshGroupInfo({
          groupCode: String(grpRes.data.group_code),
          branchCount: mapped.length,
          dipCount: mapped.filter((b) => b.academic_level === 'DIPLOMA').length,
          degCount: mapped.filter((b) => b.academic_level === 'DEGREE').length,
          maxSemester: Number(grpRes.data.max_semester ?? 2) || 2,
          hasDipDesh: mapped.some((b) => String(b.branch_code ?? '').toUpperCase() === 'DIP-DESH'),
        });
      } else {
        setDeshGroupInfo(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [currentRole]);

  const branchesForLevel = useMemo(
    () => branches.filter((b) => b.academic_level === academicLevel && b.status === 'ACTIVE'),
    [branches, academicLevel]
  );

  const diplomaBranches = useMemo(
    () => branches.filter((b) => b.academic_level === 'DIPLOMA' && b.status === 'ACTIVE'),
    [branches]
  );
  const degreeBranches = useMemo(
    () => branches.filter((b) => b.academic_level === 'DEGREE' && b.status === 'ACTIVE'),
    [branches]
  );

  const toggleFacultyBranch = (bid: string) => {
    setFacultyBranchIds((prev) => {
      const exists = prev.includes(bid);
      const next = exists ? prev.filter((x) => x !== bid) : [...prev, bid];
      if (!exists && !facultyPrimaryBranchId) setFacultyPrimaryBranchId(bid);
      else if (exists && facultyPrimaryBranchId === bid) setFacultyPrimaryBranchId(next[0] ?? '');
      return next;
    });
  };

  const inspectExistingFaculty = async (rawEmail: string): Promise<ExistingFacultyLookup | null> => {
    if (role !== 'FACULTY') {
      setExistingFacultyMatch(null);
      return null;
    }
    const check = validateEmail(rawEmail);
    if (!check.valid) {
      setExistingFacultyMatch(null);
      return null;
    }
    const res = await lookupExistingStaffByEmail(check.value, branches);
    if (res.exists) {
      setExistingFacultyMatch(res);
      if (res.isFaculty) {
        if (res.name && !fullName.trim()) setFullName(res.name);
        if (res.employeeId && !employeeId.trim()) setEmployeeId(res.employeeId);
        if (res.assignedBranchIds.length > 0) {
          setFacultyBranchIds((prev) => Array.from(new Set([...res.assignedBranchIds, ...prev])));
          setFacultyPrimaryBranchId((prev) => prev || res.branchId || res.assignedBranchIds[0] || '');
        }
      }
    } else {
      setExistingFacultyMatch(null);
    }
    return res;
  };

  if (currentRole !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const isLinkingExistingFaculty = Boolean(
    role === 'FACULTY' && existingFacultyMatch?.exists && existingFacultyMatch.isFaculty
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || loading || redirecting) return;
    setError(null);
    setNotice(null);

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      setError(emailCheck.error || 'Valid email is required.');
      return;
    }

    if (!VALID_ROLES.includes(role)) {
      setError('Invalid role selected.');
      return;
    }

    // Check existing Faculty BEFORE enforcing fresh password creation
    const facultyLookup = role === 'FACULTY'
      ? (existingFacultyMatch?.exists && existingFacultyMatch.facultyId
        ? existingFacultyMatch
        : await inspectExistingFaculty(emailCheck.value))
      : null;

    const linkingExisting = Boolean(role === 'FACULTY' && facultyLookup?.exists && facultyLookup.isFaculty);

    if (!linkingExisting) {
      const pwCheck = validateStrongPassword(password, emailCheck.value);
      if (!pwCheck.valid) {
        setError(pwCheck.error || 'Please choose a stronger password.');
        return;
      }

      if (password !== confirmPassword) {
        setError('Confirm Password does not match Initial Password.');
        return;
      }
    }

    if (role === 'HOD') {
      const nameCheck = validatePersonName(fullName, 'HOD Full Name');
      if (!nameCheck.valid) {
        setError(nameCheck.error || 'HOD Full Name is required.');
        return;
      }
      const isDeshGroup = hodAssignmentMode === 'DESH_GROUP';
      if (isDeshGroup) {
        if (!deshGroupInfo || deshGroupInfo.branchCount === 0) {
          setError('DESH Department Group is unavailable or has no active branches. Apply Migrations 047–049 first.');
          return;
        }
        if (deshGroupInfo.hasDipDesh) {
          setError('Security block: legacy DIP-DESH branch must not be mapped inside DESH Group.');
          return;
        }
      } else if (!branchId && branchesForLevel.length > 0) {
        setError('Please select a branch for this HOD.');
        return;
      }

      const selectedBranch = isDeshGroup ? null : (branches.find((b) => b.id === branchId) ?? null);
      submitLockRef.current = true;
      setLoading(true);
      try {
        const res = await provisionAdminHodAccount({
          name: nameCheck.value,
          email: emailCheck.value,
          password,
          employeeId: sanitizeText(employeeId, 40) || null,
          branchId: isDeshGroup ? null : (branchId || null),
          branchName: isDeshGroup ? null : (selectedBranch?.branch_name ?? null),
          groupCode: isDeshGroup ? deshGroupInfo!.groupCode : null,
          accountStatus: 'ACTIVE',
          replaceExisting: isDeshGroup ? false : replaceExistingHod,
          mustChangePassword,
        });

        if (!res.ok) {
          if (res.clearPasswords) {
            setPassword('');
            setConfirmPassword('');
          }
          setError(res.error || 'Unable to create HOD user account.');
          return;
        }

        invalidateCurrentHodScopeCache();
        setPassword('');
        setConfirmPassword('');
        setNotice(
          isDeshGroup
            ? `Successfully created DESH Group HOD "${nameCheck.value}" (${deshGroupInfo!.branchCount} branches · FY Sem 1–${deshGroupInfo!.maxSemester}). Navigating to Users list…`
            : `Successfully created HOD user & department profile for "${nameCheck.value}". Navigating to Users list…`
        );
        setRedirecting(true);
        redirectTimerRef.current = window.setTimeout(() => navigate('/admin/users'), 700);
      } finally {
        submitLockRef.current = false;
        setLoading(false);
      }
      return;
    }

    const isStaffRole = role === 'FACULTY' || role === 'LAB_ASSISTANT';
    let validatedStaffName = '';
    if (isStaffRole) {
      const effectiveStaffName = fullName.trim() || (linkingExisting ? facultyLookup?.name ?? '' : '');
      const nameCheck = validatePersonName(effectiveStaffName, `${ROLE_LABELS[role]} Full Name`);
      if (!nameCheck.valid) {
        setError(nameCheck.error || `${ROLE_LABELS[role]} Full Name is required.`);
        return;
      }
      if (role === 'FACULTY') {
        if (facultyBranchIds.length === 0 && branches.length > 0) {
          setError('Please select at least one active branch for this Faculty member.');
          return;
        }
      } else if (!branchId) {
        setError(`Please select a branch for this ${ROLE_LABELS[role]}.`);
        return;
      }
      validatedStaffName = nameCheck.value;
    }

    const effectiveFacPrimaryId =
      role === 'FACULTY'
        ? (facultyPrimaryBranchId && facultyBranchIds.includes(facultyPrimaryBranchId)
          ? facultyPrimaryBranchId
          : (facultyBranchIds[0] ?? ''))
        : branchId;
    const selectedStaffBranch = isStaffRole
      ? (branches.find((b) => b.id === effectiveFacPrimaryId) ?? null)
      : null;

    if (role === 'FACULTY' && facultyLookup?.exists && !facultyLookup.isFaculty) {
      setError(
        `Cannot reuse "${emailCheck.value}": an existing ${facultyLookup.role || 'portal'} account already uses this email.`
      );
      return;
    }

    if (role === 'FACULTY' && facultyLookup?.exists && facultyLookup.isFaculty && facultyLookup.facultyId) {
      const branchConflict = getFacultyBranchConflictError(
        facultyBranchIds,
        facultyLookup.assignedBranchIds,
        branches
      );
      if (branchConflict) {
        setError(branchConflict);
        return;
      }
    }

    submitLockRef.current = true;
    setLoading(true);
    try {
      if (role === 'FACULTY' && facultyLookup?.exists && facultyLookup.isFaculty && facultyLookup.facultyId) {
        const assignRes = await assignExistingFacultyToBranches({
          facultyId: facultyLookup.facultyId,
          email: emailCheck.value,
          branchIds: facultyBranchIds,
          primaryBranchId: effectiveFacPrimaryId || facultyLookup.branchId || facultyBranchIds[0],
          name: validatedStaffName,
          employeeId: sanitizeText(employeeId, 40) || undefined,
          appendToExisting: true,
          requireNewBranch: true,
          existingAssignedBranchIds: facultyLookup.assignedBranchIds,
          branches,
        });
        if (!assignRes.ok) {
          setError(assignRes.error || 'Failed to assign branches to existing Faculty account.');
          return;
        }
        invalidateCurrentFacultyContextCache();
        setPassword('');
        setConfirmPassword('');
        setNotice(
          `Assigned "${validatedStaffName}" across ${facultyBranchIds.length} branch(es) without duplicating Auth login.`
        );
        setRedirecting(true);
        redirectTimerRef.current = window.setTimeout(() => navigate('/admin/faculty'), 700);
        return;
      }

      if (role === 'LAB_ASSISTANT') {
        const { data: existingFac, error: facCheckErr } = await supabase
          .from('faculty')
          .select('id')
          .ilike('email', escapeLikePattern(emailCheck.value))
          .limit(1)
          .maybeSingle();

        if (facCheckErr) {
          setError(sanitizeErrorMessage(facCheckErr, 'Unable to verify existing staff email.'));
          return;
        }

        if (existingFac?.id) {
          setError(
            `Duplicate ${ROLE_LABELS[role]}: a staff directory record with email "${emailCheck.value}" already exists.`
          );
          return;
        }
      }

      const res = await provisionAdminUserAccount({
        email: emailCheck.value,
        password,
        role,
        mustChangePassword,
        name: isStaffRole ? validatedStaffName : undefined,
        department: selectedStaffBranch?.branch_name ?? null,
        branchId: selectedStaffBranch?.id ?? null,
        branchIds: role === 'FACULTY' ? facultyBranchIds : undefined,
        academicLevel: isStaffRole ? (selectedStaffBranch?.academic_level ?? academicLevel) : null,
        employeeId: isStaffRole ? (sanitizeText(employeeId, 40) || null) : null,
      });

      if (!res.ok) {
        if (res.clearPasswords) {
          setPassword('');
          setConfirmPassword('');
        }
        setError(res.error || 'Unable to create user account.');
        return;
      }

      if (isStaffRole && res.userId && !res.staffSynced) {
        const staffFullPayload: Record<string, unknown> = {
          id: res.userId,
          name: validatedStaffName,
          email: emailCheck.value,
          employee_id: sanitizeText(employeeId, 40) || null,
          department: selectedStaffBranch?.branch_name ?? null,
          academic_level: selectedStaffBranch?.academic_level ?? academicLevel,
          branch_id: selectedStaffBranch?.id ?? null,
          account_status: 'ACTIVE',
        };
        let facRes = await supabase.from('faculty').upsert(staffFullPayload, { onConflict: 'id' });
        if (facRes.error && isMissingColumnError(facRes.error)) {
          facRes = await supabase.from('faculty').upsert(
            {
              id: res.userId,
              name: validatedStaffName,
              email: emailCheck.value,
              department: selectedStaffBranch?.branch_name ?? null,
            },
            { onConflict: 'id' }
          );
        }
        if (facRes.error) {
          setPassword('');
          setConfirmPassword('');
          setError(
            `Auth login created for "${emailCheck.value}", but faculty directory sync failed: ${sanitizeErrorMessage(facRes.error, 'Directory write error.')} Edit the directory profile under Faculty Overview.`
          );
          return;
        }
        if (role === 'FACULTY' && facultyBranchIds.length > 0) {
          const fbRes = await assignFacultyBranches({
            facultyId: res.userId,
            branchIds: facultyBranchIds,
            primaryBranchId: effectiveFacPrimaryId || facultyBranchIds[0],
            branches,
          });
          if (!fbRes.ok) {
            setPassword('');
            setConfirmPassword('');
            setError(
              `Auth login and profile created for "${emailCheck.value}", but branch assignment failed: ${fbRes.error || 'Please assign branches under Faculty Overview.'}`
            );
            return;
          }
        }
      }

      if (isStaffRole) invalidateCurrentFacultyContextCache();
      setPassword('');
      setConfirmPassword('');
      setNotice(
        isStaffRole
          ? `Successfully created ${ROLE_LABELS[role]} account & department profile for "${validatedStaffName}".`
          : `Successfully created ${ROLE_LABELS[role]} account for "${emailCheck.value}".`
      );
      setRedirecting(true);
      redirectTimerRef.current = window.setTimeout(() => navigate('/admin/users'), 700);
    } finally {
      submitLockRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Create User"
        backTo="/admin/users"
        backLabel="Back to Users"
      />

      {error && <div role="alert" className="alert-error max-w-lg">{error}</div>}
      {notice && <div role="status" className="alert-success max-w-lg">{notice}</div>}

      <form onSubmit={handleSubmit} className={`card-fintech space-y-4 ${role === 'FACULTY' ? 'max-w-2xl' : 'max-w-lg'}`} noValidate>
        <div>
          <label htmlFor="create-user-email" className="form-label">
            Institutional Email <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
          </label>
          <input
            id="create-user-email"
            type="email"
            required
            maxLength={254}
            autoComplete="off"
            placeholder="name@domain.com"
            className="w-full"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (existingFacultyMatch) setExistingFacultyMatch(null);
            }}
            onBlur={(e) => void inspectExistingFaculty(e.target.value)}
          />
        </div>
        {isLinkingExistingFaculty && (
          <div role="status" className="rounded-xl border border-cyan-500/40 bg-cyan-50 p-3 text-xs text-cyan-950 dark:bg-[#0D213F] dark:text-cyan-100">
            <strong>Existing Faculty Detected ({existingFacultyMatch?.name || existingFacultyMatch?.email}):</strong>{' '}
            Check any additional branches below to link them to this existing Faculty account without creating a duplicate login.
          </div>
        )}
        {!isLinkingExistingFaculty && (
          <>
            <div>
              <label htmlFor="create-user-pw" className="form-label">
                Initial Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <div className="relative">
                <input
                  id="create-user-pw"
                  type={showPassword ? 'text' : 'password'}
                  required
                  maxLength={128}
                  autoComplete="new-password"
                  placeholder="Minimum 8 chars (upper, lower, digit, symbol)"
                  className="w-full !pr-11"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-pressed={showPassword}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-1 flex w-10 items-center justify-center rounded-lg text-[#64748B] hover:text-[#2563EB] dark:text-[#8294BC] dark:hover:text-[#00E5FF]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
              <PasswordStrengthMeter password={password} email={email} />
            </div>
            <div>
              <label htmlFor="create-user-confirm-pw" className="form-label">
                Confirm Initial Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="create-user-confirm-pw"
                type={showPassword ? 'text' : 'password'}
                required
                maxLength={128}
                autoComplete="new-password"
                placeholder="Re-enter initial password"
                className="w-full"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
          </>
        )}
        <div>
          <label htmlFor="create-user-role" className="form-label">
            Institutional Role <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
          </label>
          <select
            id="create-user-role"
            value={role}
            onChange={(e) => {
              const nextRole = e.target.value as Role;
              setRole(nextRole);
              setReplaceExistingHod(false);
              if (nextRole !== 'FACULTY') setExistingFacultyMatch(null);
            }}
            className="w-full"
          >
            {VALID_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </div>

        {(role === 'HOD' || role === 'FACULTY' || role === 'LAB_ASSISTANT') && (
          <div className="space-y-4 rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-4 dark:border-[#3B82F6]/20 dark:bg-[#111B40]">
            <div>
              <label htmlFor="create-hod-name" className="form-label">
                {ROLE_LABELS[role]} Full Name <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="create-hod-name"
                type="text"
                required
                maxLength={100}
                placeholder={role === 'HOD' ? 'e.g. Dr. Anjali Sharma' : 'e.g. Prof. Rohan Kulkarni'}
                className="w-full"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </div>

            {role === 'FACULTY' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="form-label mb-0">
                    Assigned Branches ({facultyBranchIds.length} selected) <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                  </span>
                  {facultyBranchIds.length > 1 && (
                    <select
                      aria-label="Primary home branch"
                      value={facultyPrimaryBranchId}
                      onChange={(e) => setFacultyPrimaryBranchId(e.target.value)}
                      className="w-full max-w-full sm:w-auto text-xs"
                    >
                      {facultyBranchIds.map((bid) => {
                        const b = branches.find((br) => br.id === bid);
                        return b ? (
                          <option key={bid} value={bid}>
                            Primary: {b.academic_level} · {b.branch_name}
                          </option>
                        ) : null;
                      })}
                    </select>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {[
                    { title: 'Diploma', list: diplomaBranches },
                    { title: 'Degree', list: degreeBranches },
                  ].map((grp) => (
                    <div key={grp.title} className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5 dark:border-[#1E3266] dark:bg-[#0B122C]/70">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-[#2563EB] dark:text-[#00E5FF]">
                        {grp.title}
                      </div>
                      {grp.list.map((b) => {
                        const checked = facultyBranchIds.includes(b.id);
                        const alreadyAssigned = Boolean(
                          isLinkingExistingFaculty && existingFacultyMatch?.assignedBranchIds.includes(b.id)
                        );
                        return (
                          <label key={b.id} className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#0B122C] dark:text-[#F4F7FF] cursor-pointer">
                            <span className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleFacultyBranch(b.id)}
                              />
                              <span className="break-words">{b.branch_name} ({b.branch_code})</span>
                            </span>
                            {alreadyAssigned && (
                              <span className="shrink-0 text-[10px] font-bold uppercase text-[#2563EB] dark:text-[#00E5FF]">
                                Already Assigned
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {role === 'HOD' && (
                  <div>
                    <label htmlFor="create-hod-scope" className="form-label">Assignment Scope</label>
                    <select
                      id="create-hod-scope"
                      value={hodAssignmentMode}
                      onChange={(e) => {
                        const next = e.target.value as 'SINGLE_BRANCH' | 'DESH_GROUP';
                        setHodAssignmentMode(next);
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
                  </div>
                )}
                {role === 'HOD' && hodAssignmentMode === 'DESH_GROUP' ? (
                  <p className={`text-[11px] ${deshGroupInfo ? 'text-[#475569] dark:text-[#B8C7E8]' : 'text-rose-600 dark:text-rose-400'}`}>
                    {deshGroupInfo
                      ? `Covers ${deshGroupInfo.dipCount} Diploma + ${deshGroupInfo.degCount} Degree branches · Semesters 1–${deshGroupInfo.maxSemester} (FY) only · DIP-DESH excluded.`
                      : 'DESH Group is unavailable until Migrations 047–049 are applied.'}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="create-hod-level" className="form-label">
                        Academic Level <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                      </label>
                      <select
                        id="create-hod-level"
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
                      <label htmlFor="create-hod-branch" className="form-label">
                        {role === 'HOD' ? 'Branch Ownership' : 'Assigned Department / Branch'} {branchesForLevel.length > 0 && <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>}
                      </label>
                      <select
                        id="create-hod-branch"
                        value={branchId}
                        onChange={(e) => {
                          setBranchId(e.target.value);
                          setReplaceExistingHod(false);
                        }}
                        className="w-full"
                        required
                      >
                        <option value="">
                          {branchesForLevel.length === 0 ? `No active ${academicLevel} branches` : `Select ${academicLevel} Branch`}
                        </option>
                        {branchesForLevel.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.branch_name} ({b.branch_code})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div>
              <label htmlFor="create-hod-empid" className="form-label">Employee ID (Optional)</label>
              <input
                id="create-hod-empid"
                type="text"
                maxLength={40}
                placeholder={role === 'HOD' ? 'e.g. HOD-204' : 'e.g. FAC-108'}
                className="w-full"
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
              />
            </div>

            {role === 'HOD' && hodAssignmentMode === 'SINGLE_BRANCH' && (
              <label className="flex items-center gap-2.5 text-xs font-semibold text-[#0B122C] dark:text-[#F4F7FF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={replaceExistingHod}
                  onChange={(e) => setReplaceExistingHod(e.target.checked)}
                />
                <span>Replace active HOD if this branch already has one assigned</span>
              </label>
            )}
          </div>
        )}

        <label className="flex items-center gap-2.5 rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] px-3.5 py-2.5 text-xs font-semibold text-[#0B122C] dark:border-[#3B82F6]/20 dark:bg-[#111B40] dark:text-[#F4F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={mustChangePassword}
            onChange={(e) => setMustChangePassword(e.target.checked)}
          />
          <span>Require password change on first login</span>
        </label>

        {role === 'STUDENT' && (
          <div className="flex items-start gap-2 rounded-xl border border-[#93C5FD] bg-[#EFF6FF]/65 p-3 text-xs text-[#1D4ED8] dark:border-[#00E5FF]/35 dark:bg-[#172554] dark:text-[#EAD8FC]">
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Ensure a matching student record exists under Student Management or Excel import.
            </span>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2.5 pt-2">
          <button
            type="button"
            disabled={loading || redirecting}
            onClick={() => navigate('/admin/users')}
            className="btn-fintech-secondary text-xs sm:text-sm"
          >
            Cancel
          </button>
          <button type="submit" disabled={loading || redirecting} className="btn-fintech text-xs sm:text-sm">
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>
              {loading
                ? role === 'LAB_ASSISTANT'
                  ? 'Creating Lab Assistant...'
                  : role === 'HOD'
                    ? 'Creating HOD...'
                    : 'Creating…'
                : 'Create User'}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
};

export default UserCreate;
