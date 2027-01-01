// src/pages/admin/HodsList.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import {
  AlertTriangle,
  Edit2,
  GitBranch,
  History,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserCog,
  UserX,
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { inspectEdgeInvokeFailure, invokeEdgeWithResilience } from '../../lib/edgeInvokeHelper';
import PageHeader from '../../components/ui/PageHeader';
import ModalDialog from '../../components/ui/ModalDialog';
import PasswordResetModal from '../../components/common/PasswordResetModal';
import { PasswordResetTarget } from '../../lib/passwordManagement';
import { StatCard } from '../../components/ui/DashboardCard';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import {
  AcademicLevel,
  AccountStatus,
  AdminHodAssignmentRow,
  AdminHodAuditRow,
  AdminHodRow,
  AdminProfileRow,
  BranchRow,
  fetchAllPages,
  fetchBranchesSafe,
  fetchHodsSafe,
  fetchProfilesSafe,
  formatDateShort,
  formatDateTimeShort,
  isMissingRelationError,
  isRpcMissingError,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { invalidateCurrentHodScopeCache } from '../../lib/hodHelpers';

const formatAuditDetails = (details: Record<string, unknown> | null | undefined): string => {
  if (!details || Object.keys(details).length === 0) return '—';
  const entries = Object.entries(details)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  return entries.join(' · ') || '—';
};

const HodsList: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const initialStatus = searchParams.get('status');
  const [statusFilter, setStatusFilter] = useState<'ALL' | AccountStatus>(
    initialStatus === 'ACTIVE' || initialStatus === 'DISABLED' ? initialStatus : 'ALL'
  );
  const [levelFilter, setLevelFilter] = useState<'ALL' | AcademicLevel | 'DESH_GROUP'>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 180);

  const [hods, setHods] = useState<AdminHodRow[]>([]);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [profiles, setProfiles] = useState<AdminProfileRow[]>([]);
  const [activeGroupByHodId, setActiveGroupByHodId] = useState<Record<string, { groupCode: string; label: string }>>({});

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Enable/Disable Modal
  const [statusTarget, setStatusTarget] = useState<AdminHodRow | null>(null);
  const [statusReason, setStatusReason] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusModalError, setStatusModalError] = useState<string | null>(null);

  // Assign / Reassign Branch Modal
  const [assignTarget, setAssignTarget] = useState<AdminHodRow | null>(null);
  const [assignLevel, setAssignLevel] = useState<AcademicLevel | 'DESH_GROUP'>('DIPLOMA');
  const [assignBranchId, setAssignBranchId] = useState('');
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [assignNotes, setAssignNotes] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  // Assignment History & Audit Modal
  const [historyTarget, setHistoryTarget] = useState<AdminHodRow | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [assignments, setAssignments] = useState<AdminHodAssignmentRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminHodAuditRow[]>([]);
  const [passwordResetTarget, setPasswordResetTarget] = useState<PasswordResetTarget | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [hRes, bRes, pRes, grpLinkRes, grpMetaRes] = await Promise.all([
      fetchHodsSafe(),
      fetchBranchesSafe(),
      fetchProfilesSafe(),
      supabase
        .from('hod_department_groups')
        .select('hod_id,group_id,assigned_at')
        .eq('is_active', true)
        .order('assigned_at', { ascending: true }),
      supabase
        .from('department_groups')
        .select('id,group_code,first_year_only,max_semester,status')
        .eq('status', 'ACTIVE'),
    ]);
    const firstErr = hRes.error || bRes.error || pRes.error
      || (grpLinkRes.error && !isMissingRelationError(grpLinkRes.error) ? sanitizeErrorMessage(grpLinkRes.error, 'Failed to load HOD group links.') : null)
      || (grpMetaRes.error && !isMissingRelationError(grpMetaRes.error) ? sanitizeErrorMessage(grpMetaRes.error, 'Failed to load department groups.') : null);
    if (firstErr) setError(firstErr);
    setHods(hRes.data);
    setBranches(bRes.data);
    setProfiles(pRes.data);
    const grpMap: Record<string, { groupCode: string; label: string }> = {};
    if (!grpLinkRes.error && !grpMetaRes.error) {
      const metaById = new Map((grpMetaRes.data ?? []).map((g: any) => [g.id, g]));
      for (const row of grpLinkRes.data ?? []) {
        if (!grpMap[row.hod_id]) {
          const meta = metaById.get(row.group_id);
          if (meta) {
            const code = String(meta.group_code);
            grpMap[row.hod_id] = {
              groupCode: code,
              label: meta.first_year_only ? `${code} Group (FY · Sem 1–${meta.max_semester ?? 2})` : `${code} Group`,
            };
          }
        }
      }
    }
    setActiveGroupByHodId(grpMap);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ADMIN') loadData();
  }, [role, loadData]);

  const profileByUserOrEmail = useMemo(() => {
    const byId = new Map<string, AdminProfileRow>();
    const byEmail = new Map<string, AdminProfileRow>();
    profiles.forEach((p) => {
      byId.set(p.id, p);
      if (p.email) byEmail.set(normKey(p.email), p);
    });
    return { byId, byEmail };
  }, [profiles]);

  const enrichedHods = useMemo(() => {
    return hods.map((h) => {
      const profile =
        (h.user_id ? profileByUserOrEmail.byId.get(h.user_id) : undefined) ??
        profileByUserOrEmail.byEmail.get(normKey(h.email));
      const groupInfo = !h.branch_id ? activeGroupByHodId[h.id] ?? null : null;
      const matchedBranch = groupInfo
        ? null
        : resolveRecordBranch(
          { branch_id: h.branch_id, academic_level: h.academic_level, branchName: h.department },
          branches
        );
      const effectiveStatus: AccountStatus =
        h.account_status === 'DISABLED' || profile?.account_status === 'DISABLED'
          ? 'DISABLED'
          : 'ACTIVE';
      return {
        hod: h,
        profile,
        groupInfo,
        matchedBranch,
        effectiveStatus,
        effectiveLevel: groupInfo ? ('DESH_GROUP' as const) : (matchedBranch?.academic_level ?? h.academic_level ?? null),
        effectiveBranchLabel: groupInfo
          ? groupInfo.label
          : matchedBranch
            ? `${matchedBranch.branch_name} (${matchedBranch.branch_code})`
            : h.department || null,
        lastLogin: profile?.last_login_at ?? null,
      };
    });
  }, [hods, profileByUserOrEmail, branches, activeGroupByHodId]);

  const counts = useMemo(() => {
    const total = enrichedHods.length;
    const active = enrichedHods.filter((e) => e.effectiveStatus === 'ACTIVE').length;
    const disabled = total - active;

    const activeBranchIds = new Set(
      enrichedHods
        .filter((e) => e.effectiveStatus === 'ACTIVE' && e.matchedBranch)
        .map((e) => e.matchedBranch!.id)
    );
    const unassignedBranches = branches.filter(
      (b) => b.status === 'ACTIVE' && !activeBranchIds.has(b.id)
    );

    return { total, active, disabled, unassignedBranches };
  }, [enrichedHods, branches]);

  const filteredRows = useMemo(() => {
    return enrichedHods.filter((e) => {
      if (statusFilter !== 'ALL' && e.effectiveStatus !== statusFilter) return false;
      if (levelFilter !== 'ALL' && e.effectiveLevel !== levelFilter) return false;
      if (debouncedSearchTerm.trim()) {
        const q = debouncedSearchTerm.trim().toLowerCase();
        const hit =
          e.hod.name.toLowerCase().includes(q) ||
          e.hod.email.toLowerCase().includes(q) ||
          (e.hod.employee_id ?? '').toLowerCase().includes(q) ||
          (e.effectiveBranchLabel ?? '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [enrichedHods, statusFilter, levelFilter, debouncedSearchTerm]);

  const openStatusDialog = (hod: AdminHodRow) => {
    setStatusTarget(hod);
    setStatusReason('');
    setStatusModalError(null);
  };

  const handleToggleStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (statusBusy || !statusTarget) return;

    const currentStatus =
      enrichedHods.find((x) => x.hod.id === statusTarget.id)?.effectiveStatus ?? 'ACTIVE';
    const nextStatus: AccountStatus = currentStatus === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';

    setStatusBusy(true);
    setStatusModalError(null);
    setError(null);
    setSuccess(null);

    const cleanReason = sanitizeText(statusReason, 300) || null;

    let handledViaEdge = false;
    try {
      const { data, error: fnErr } = await invokeEdgeWithResilience<{ error?: string }>(
        () =>
          supabase.functions.invoke('admin-hod-manager', {
            body: {
              action: 'set_hod_status',
              hodId: statusTarget.id,
              status: nextStatus,
              reason: cleanReason,
            },
          }),
        { timeoutMs: 15_000, retryable: false, circuitKey: 'admin-hod-manager' }
      );
      if (!fnErr && !data?.error) {
        handledViaEdge = true;
      } else {
        const inspected = await inspectEdgeInvokeFailure(
          data,
          fnErr,
          'Unable to update HOD status.'
        );
        if (!inspected.fallbackAllowed) {
          setStatusModalError(inspected.errorMessage);
          setStatusBusy(false);
          return;
        }
      }
    } catch {
      // Edge function unreachable; fall through to atomic PostgreSQL RPC enforcement
    }

    if (!handledViaEdge) {
      const { error: rpcErr } = await supabase.rpc('admin_set_hod_status', {
        p_hod_id: statusTarget.id,
        p_status: nextStatus,
        p_reason: cleanReason,
      });
      if (rpcErr) {
        setStatusModalError(sanitizeErrorMessage(rpcErr, 'Failed to change HOD account status.'));
        setStatusBusy(false);
        return;
      }
    }

    invalidateCurrentHodScopeCache();
    setStatusBusy(false);
    setSuccess(
      nextStatus === 'DISABLED'
        ? `Disabled HOD "${statusTarget.name}". Portal and database access are now restricted; all historical records remain preserved.`
        : `Re-enabled HOD "${statusTarget.name}". Authorized access has been restored.`
    );
    setStatusTarget(null);
    await loadData();
  };

  const openAssignDialog = (hod: AdminHodRow, matchedBranch: BranchRow | null) => {
    setAssignTarget(hod);
    if (!hod.branch_id && activeGroupByHodId[hod.id]) {
      setAssignLevel('DESH_GROUP');
      setAssignBranchId('');
    } else {
      setAssignLevel(matchedBranch?.academic_level ?? hod.academic_level ?? 'DIPLOMA');
      setAssignBranchId(matchedBranch?.id ?? hod.branch_id ?? '');
    }
    setReplaceExisting(false);
    setAssignNotes('');
    setAssignError(null);
  };

  const conflictingHodOnSelectedBranch = useMemo(() => {
    if (!assignTarget || !assignBranchId) return null;
    return (
      enrichedHods.find(
        (e) =>
          e.hod.id !== assignTarget.id &&
          e.effectiveStatus === 'ACTIVE' &&
          e.matchedBranch?.id === assignBranchId
      )?.hod ?? null
    );
  }, [assignTarget, assignBranchId, enrichedHods]);

  const handleAssignBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (assignBusy || !assignTarget) return;

    if (assignLevel === 'DESH_GROUP') {
      setAssignBusy(true);
      setAssignError(null);
      // Prefer single-transaction atomic switch RPC (Migration 049); fallback safely if absent
      const { error: swErr } = await supabase.rpc('admin_switch_hod_assignment', {
        p_hod_id: assignTarget.id,
        p_target_kind: 'GROUP',
        p_branch_id: null,
        p_group_code: 'DESH',
        p_replace_existing: false,
        p_notes: sanitizeText(assignNotes, 300) || null,
      });
      if (!swErr) {
        invalidateCurrentHodScopeCache();
        setAssignBusy(false);
        setSuccess(`Assigned "${assignTarget.name}" as DESH Group HOD (11 branches · FY Sem 1–2).`);
        setAssignTarget(null);
        await loadData();
        return;
      }
      if (!isRpcMissingError(swErr, 'admin_switch_hod_assignment')) {
        setAssignBusy(false);
        setAssignError(sanitizeErrorMessage(swErr, 'Failed to switch HOD assignment to DESH Group.'));
        return;
      }
      if (assignTarget.branch_id) {
        const { error: unErr } = await supabase.rpc('admin_assign_hod_branch', {
          p_hod_id: assignTarget.id,
          p_new_branch_id: null,
          p_replace_existing: false,
          p_notes: 'Converted to DESH Group HOD',
        });
        if (unErr) {
          setAssignBusy(false);
          setAssignError(sanitizeErrorMessage(unErr, 'Failed to clear individual branch assignment.'));
          return;
        }
      }
      const { error: grpErr } = await supabase.rpc('admin_assign_hod_group', {
        p_hod_id: assignTarget.id,
        p_group_code: 'DESH',
        p_assign: true,
        p_notes: sanitizeText(assignNotes, 300) || null,
      });
      setAssignBusy(false);
      if (grpErr) {
        setAssignError(
          sanitizeErrorMessage(
            grpErr,
            assignTarget.branch_id
              ? 'Individual branch was cleared, but DESH group assignment failed. Retry assigning DESH Group or restore the branch.'
              : 'Failed to assign DESH group.'
          )
        );
        return;
      }
      invalidateCurrentHodScopeCache();
      setSuccess(`Assigned "${assignTarget.name}" as DESH Group HOD (11 branches · FY Sem 1–2).`);
      setAssignTarget(null);
      await loadData();
      return;
    }

    if (conflictingHodOnSelectedBranch && !replaceExisting) {
      setAssignError(
        `This branch already has active HOD "${conflictingHodOnSelectedBranch.name}". Confirm replacement below to reassign.`
      );
      return;
    }

    setAssignBusy(true);
    setAssignError(null);

    if (!assignTarget.branch_id && activeGroupByHodId[assignTarget.id]) {
      const grpCode = activeGroupByHodId[assignTarget.id].groupCode || 'DESH';
      const { error: grpUnErr } = await supabase.rpc('admin_assign_hod_group', {
        p_hod_id: assignTarget.id,
        p_group_code: grpCode,
        p_assign: false,
        p_notes: 'Switched to individual branch assignment',
      });
      if (grpUnErr) {
        setAssignBusy(false);
        setAssignError(sanitizeErrorMessage(grpUnErr, 'Failed to remove existing department group assignment before changing branch.'));
        return;
      }
    }

    const { error: rpcErr } = await supabase.rpc('admin_assign_hod_branch', {
      p_hod_id: assignTarget.id,
      p_new_branch_id: assignBranchId || null,
      p_replace_existing: replaceExisting,
      p_notes: sanitizeText(assignNotes, 300) || null,
    });

    setAssignBusy(false);
    if (rpcErr) {
      setAssignError(sanitizeErrorMessage(rpcErr, 'Failed to update branch assignment.'));
      return;
    }

    invalidateCurrentHodScopeCache();
    setSuccess(`Updated branch assignment for "${assignTarget.name}".`);
    setAssignTarget(null);
    await loadData();
  };

  const openHistoryDialog = async (hod: AdminHodRow) => {
    setHistoryTarget(hod);
    setHistoryLoading(true);
    setHistoryError(null);
    setAssignments([]);
    setAuditLogs([]);

    const [aRes, lRes] = await Promise.all([
      fetchAllPages<AdminHodAssignmentRow>((from, to) =>
        supabase
          .from('hod_branch_assignments')
          .select('id,hod_id,branch_id,is_current,assigned_by,assigned_at,unassigned_by,unassigned_at,notes')
          .eq('hod_id', hod.id)
          .order('assigned_at', { ascending: false })
          .range(from, to)
      ),
      supabase
        .from('hod_audit_logs')
        .select('id,hod_id,action,branch_id,actor_id,actor_email,details,created_at')
        .eq('hod_id', hod.id)
        .order('created_at', { ascending: false })
        .limit(200),
    ]);

    const realErr =
      (aRes.error && !isMissingRelationError(aRes.error) ? sanitizeErrorMessage(aRes.error, 'Unable to load assignment history.') : null) ||
      (lRes.error && !isMissingRelationError(lRes.error) ? sanitizeErrorMessage(lRes.error, 'Unable to load audit logs.') : null);
    if (realErr) setHistoryError(realErr);

    setAssignments(aRes.error ? [] : aRes.data);
    setAuditLogs(lRes.error ? [] : lRes.data);
    setHistoryLoading(false);
  };

  if (role !== 'ADMIN') return <p role="alert" className="alert-error">Access denied.</p>;

  const assignBranchOptions = branches.filter(
    (b) => b.academic_level === assignLevel && b.status === 'ACTIVE'
  );

  const selectedStatusHodCurrent =
    enrichedHods.find((x) => x.hod.id === statusTarget?.id)?.effectiveStatus ?? 'ACTIVE';

  return (
    <div className="space-y-6">
      <PageHeader
        title="HOD Management"
        backTo="/admin"
        actions={
          <>
            <button type="button" onClick={loadData} className="btn-fintech-secondary text-xs sm:text-sm">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button type="button" onClick={() => navigate('/admin/hods/create')} className="btn-fintech text-xs sm:text-sm">
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add New HOD</span>
            </button>
          </>
        }
      />

      {error && <div role="alert" className="alert-error">{error}</div>}
      {success && <div role="status" className="alert-success">{success}</div>}

      {/* Separate Required Counts: Total HODs, Active HODs, Disabled HODs, Unassigned Branches */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total HODs" value={counts.total} icon={UserCog} />
        <StatCard label="Active HODs" value={counts.active} accent="emerald" icon={UserCheck} />
        <StatCard label="Disabled HODs" value={counts.disabled} accent="rose" icon={UserX} />
        <StatCard label="Unassigned Branches" value={counts.unassignedBranches.length} accent="amber" icon={GitBranch} />
      </div>

      {/* Unassigned Branches Quick Notice */}
      {counts.unassignedBranches.length > 0 && (
        <div className="alert-warn text-xs flex flex-wrap items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="font-bold">Unassigned Active Branches:</span>
          {counts.unassignedBranches.map((b) => (
            <span key={b.id} className="badge-amber text-[11px]">
              {b.academic_level} · {b.branch_name}
            </span>
          ))}
        </div>
      )}

      {/* Search & Filters */}
      <div className="no-print card-fintech !p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2">
            <label htmlFor="hod-search" className="form-label">Search HOD Name / Email / Branch / Employee ID</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
              <input
                id="hod-search"
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search HODs..."
                className="w-full !pl-9"
              />
            </div>
          </div>
          <div>
            <label htmlFor="hod-level-filter" className="form-label">Academic Level</label>
            <select
              id="hod-level-filter"
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value as 'ALL' | AcademicLevel | 'DESH_GROUP')}
              className="w-full"
            >
              <option value="ALL">All Levels</option>
              <option value="DIPLOMA">Diploma</option>
              <option value="DEGREE">Degree</option>
              <option value="DESH_GROUP">DESH Group</option>
            </select>
          </div>
          <div>
            <label htmlFor="hod-status-filter" className="form-label">Account Status</label>
            <select
              id="hod-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | AccountStatus)}
              className="w-full"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active / Enabled</option>
              <option value="DISABLED">Disabled</option>
            </select>
          </div>
        </div>
      </div>

      {/* HOD List Table */}
      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filteredRows.length === 0 ? (
        <EmptyState
          title="No HOD records match your filters"
          message="Try clearing your search or status filter, or provision a new HOD account."
          action={
            searchTerm || statusFilter !== 'ALL' || levelFilter !== 'ALL' ? (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setStatusFilter('ALL');
                  setLevelFilter('ALL');
                }}
                className="btn-fintech-secondary text-xs"
              >
                Reset Filters
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="md:hidden space-y-3" aria-label="HOD management mobile list">
            {filteredRows.map(({ hod, matchedBranch, effectiveStatus, effectiveLevel, effectiveBranchLabel, lastLogin }) => (
              <div key={hod.id} className="card-fintech !p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">{hod.name}</div>
                    <div className="text-xs text-[#475569] dark:text-[#B8C7E8] truncate">{hod.email}</div>
                  </div>
                  <span className={effectiveStatus === 'ACTIVE' ? 'badge-green shrink-0' : 'badge-rose shrink-0'}>
                    {effectiveStatus}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-[#64748B] dark:text-[#8294BC]">Level: </span>
                    <span className="font-semibold">{effectiveLevel ?? '—'}</span>
                  </div>
                  <div>
                    <span className="text-[#64748B] dark:text-[#8294BC]">Emp ID: </span>
                    <span className="font-mono font-semibold">{hod.employee_id || '—'}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-[#64748B] dark:text-[#8294BC]">Branch: </span>
                    <span className="font-semibold">{effectiveBranchLabel ?? 'Unassigned'}</span>
                  </div>
                  <div className="col-span-2 text-[#64748B] dark:text-[#8294BC]">
                    Last Login: {formatDateTimeShort(lastLogin)}
                  </div>
                </div>
                <div className="no-print flex flex-wrap gap-2 border-t border-[#E2E8F0] pt-2.5 dark:border-[#3B82F6]/20">
                  <button
                    type="button"
                    onClick={() => openStatusDialog(hod)}
                    className={`btn-inline-action flex-1 text-xs ${effectiveStatus === 'ACTIVE'
                      ? 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-300'
                      : 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-300'
                      }`}
                  >
                    {effectiveStatus === 'ACTIVE' ? <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" /> : <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span>{effectiveStatus === 'ACTIVE' ? 'Disable' : 'Enable'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openAssignDialog(hod, matchedBranch)}
                    className="btn-inline-action flex-1 text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                  >
                    <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Branch</span>
                  </button>
                  <Link
                    to={`/admin/hods/edit/${hod.id}`}
                    className="btn-inline-action flex-1 text-xs text-[#475569] hover:bg-[#EFF6FF] dark:text-[#B8C7E8] dark:hover:bg-[#172554]"
                  >
                    <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Edit</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() =>
                      setPasswordResetTarget({
                        id: hod.id,
                        userId: hod.user_id,
                        name: hod.name,
                        email: hod.email,
                        role: 'HOD',
                        branchLabel: effectiveBranchLabel
                          ? `${effectiveLevel ? `${effectiveLevel} · ` : ''}${effectiveBranchLabel}`
                          : effectiveLevel ?? 'Unassigned',
                      })
                    }
                    className="btn-inline-action flex-1 text-xs text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reset Password</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openHistoryDialog(hod)}
                    className="btn-inline-action flex-1 text-xs text-[#64748B] hover:bg-[#EFF6FF] dark:text-[#8294BC] dark:hover:bg-[#172554]"
                  >
                    <History className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>History</span>
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div tabIndex={0} role="region" aria-label="HOD management list" className="hidden md:block table-shell">
            <table className="min-w-[920px]">
              <caption className="sr-only">Institute Heads of Department Management Directory</caption>
              <thead>
                <tr>
                  <th scope="col">HOD Name</th>
                  <th scope="col">Email</th>
                  <th scope="col">Academic Level</th>
                  <th scope="col">Assigned Branch</th>
                  <th scope="col">Employee ID</th>
                  <th scope="col">Account Status</th>
                  <th scope="col">Created Date</th>
                  <th scope="col">Last Login</th>
                  <th scope="col" className="no-print text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map(({ hod, matchedBranch, effectiveStatus, effectiveLevel, effectiveBranchLabel, lastLogin }) => (
                  <tr key={hod.id}>
                    <td className="font-bold">{hod.name}</td>
                    <td className="text-xs text-[#475569] dark:text-[#B8C7E8]">{hod.email}</td>
                    <td>
                      {effectiveLevel ? (
                        <span className={effectiveLevel === 'DIPLOMA' ? 'badge-amethyst' : 'badge-green'}>
                          {effectiveLevel}
                        </span>
                      ) : (
                        <span className="text-xs text-[#64748B] dark:text-[#8294BC]">—</span>
                      )}
                    </td>
                    <td>
                      {effectiveBranchLabel ? (
                        <span className="font-medium">{effectiveBranchLabel}</span>
                      ) : (
                        <span className="badge-amber">Unassigned</span>
                      )}
                    </td>
                    <td className="font-mono text-xs">{hod.employee_id || '—'}</td>
                    <td>
                      <span className={effectiveStatus === 'ACTIVE' ? 'badge-green' : 'badge-rose'}>
                        {effectiveStatus}
                      </span>
                    </td>
                    <td className="text-xs text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                      {formatDateShort(hod.created_at)}
                    </td>
                    <td className="text-xs text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                      {formatDateTimeShort(lastLogin)}
                    </td>
                    <td className="no-print whitespace-nowrap text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openStatusDialog(hod)}
                          className={`btn-inline-action text-xs ${effectiveStatus === 'ACTIVE'
                            ? 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-900/50'
                            : 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-900/50'
                            }`}
                        >
                          {effectiveStatus === 'ACTIVE' ? (
                            <>
                              <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Disable</span>
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Enable</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => openAssignDialog(hod, matchedBranch)}
                          className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                        >
                          <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Branch</span>
                        </button>

                        <Link
                          to={`/admin/hods/edit/${hod.id}`}
                          className="btn-inline-action text-xs text-[#475569] hover:bg-[#EFF6FF] hover:text-[#2563EB] dark:text-[#B8C7E8] dark:hover:bg-[#172554] dark:hover:text-white"
                        >
                          <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </Link>

                        <button
                          type="button"
                          onClick={() =>
                            setPasswordResetTarget({
                              id: hod.id,
                              userId: hod.user_id,
                              name: hod.name,
                              email: hod.email,
                              role: 'HOD',
                              branchLabel: effectiveBranchLabel
                                ? `${effectiveLevel ? `${effectiveLevel} · ` : ''}${effectiveBranchLabel}`
                                : effectiveLevel ?? 'Unassigned',
                            })
                          }
                          className="btn-inline-action text-xs text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
                          title="Reset HOD Password"
                        >
                          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Reset Password</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openHistoryDialog(hod)}
                          className="btn-inline-action text-xs text-[#64748B] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] dark:text-[#8294BC] dark:hover:bg-[#172554] dark:hover:text-white"
                          title="Assignment & Audit History"
                        >
                          <History className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>History</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Enable / Disable HOD Confirmation Modal */}
      <ModalDialog
        open={Boolean(statusTarget)}
        onClose={() => setStatusTarget(null)}
        preventClose={statusBusy}
        title={
          selectedStatusHodCurrent === 'ACTIVE'
            ? `Disable HOD: ${statusTarget?.name ?? ''}`
            : `Enable HOD: ${statusTarget?.name ?? ''}`
        }
        maxWidthClass="max-w-lg"
      >
        {statusModalError && <p role="alert" className="alert-error text-xs">{statusModalError}</p>}

        <form onSubmit={handleToggleStatus} className="space-y-4">
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-3.5 text-xs text-[#475569] dark:border-[#3B82F6]/20 dark:bg-[#111B40] dark:text-[#B8C7E8]">
            {selectedStatusHodCurrent === 'ACTIVE'
              ? 'Disabling immediately restricts portal access for this HOD while preserving all academic records.'
              : 'Re-enabling immediately restores portal access with previous profile information intact.'}
          </div>

          <div>
            <label htmlFor="hod-status-reason" className="form-label">Audit Reason / Note (Optional)</label>
            <textarea
              id="hod-status-reason"
              rows={2}
              maxLength={300}
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              placeholder="e.g. Sabbatical leave, administrative rotation..."
              className="w-full"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={statusBusy}
              onClick={() => setStatusTarget(null)}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={statusBusy}
              className={
                selectedStatusHodCurrent === 'ACTIVE'
                  ? 'btn-danger text-xs sm:text-sm'
                  : 'btn-fintech text-xs sm:text-sm'
              }
            >
              <span>
                {statusBusy
                  ? 'Processing…'
                  : selectedStatusHodCurrent === 'ACTIVE'
                    ? 'Confirm Disable HOD'
                    : 'Confirm Enable HOD'}
              </span>
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Branch Assignment / Reassignment Modal */}
      <ModalDialog
        open={Boolean(assignTarget)}
        onClose={() => setAssignTarget(null)}
        preventClose={assignBusy}
        title={`Assign Branch: ${assignTarget?.name ?? ''}`}
        maxWidthClass="max-w-lg"
      >
        {assignError && <p role="alert" className="alert-error text-xs">{assignError}</p>}

        <form onSubmit={handleAssignBranch} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="assign-level" className="form-label">Academic Level</label>
              <select
                id="assign-level"
                value={assignLevel}
                onChange={(e) => {
                  setAssignLevel(e.target.value as AcademicLevel | 'DESH_GROUP');
                  setAssignBranchId('');
                  setReplaceExisting(false);
                }}
                className="w-full"
              >
                <option value="DIPLOMA">Diploma</option>
                <option value="DEGREE">Degree</option>
                <option value="DESH_GROUP">DESH Group (11 Branches · FY Sem 1–2)</option>
              </select>
            </div>
            <div>
              <label htmlFor="assign-branch" className="form-label">
                {assignLevel === 'DESH_GROUP' ? 'Group Scope' : 'Assigned Branch'}
              </label>
              {assignLevel === 'DESH_GROUP' ? (
                <div
                  id="assign-branch"
                  className="rounded-lg border border-[#CBD5E1] bg-[#EFF6FF]/60 px-3 py-2 text-xs text-[#1D4ED8] dark:border-[#1E3A8A] dark:bg-[#172554] dark:text-[#00E5FF]"
                >
                  DIP-COMP/CIVIL/IF/AIML/MECH + DEG-COMP/CIVIL/AIML/MECH (coexists with branch HODs)
                </div>
              ) : (
                <select
                  id="assign-branch"
                  value={assignBranchId}
                  onChange={(e) => {
                    setAssignBranchId(e.target.value);
                    setReplaceExisting(false);
                  }}
                  className="w-full"
                >
                  <option value="">-- Unassign Branch --</option>
                  {assignBranchOptions.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.branch_name} ({b.branch_code})
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {assignLevel !== 'DESH_GROUP' && !assignBranchId && assignTarget?.branch_id && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Saving with no branch selected will leave the branch without an assigned active HOD.</span>
            </div>
          )}

          {conflictingHodOnSelectedBranch && (
            <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/40 dark:text-amber-200">
              <div>
                <strong>Conflict Warning:</strong> <strong>{conflictingHodOnSelectedBranch.name}</strong> is currently the active HOD on this branch.
              </div>
              <label className="flex items-center gap-2 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                />
                <span>Reassign branch cleanly from {conflictingHodOnSelectedBranch.name} to {assignTarget?.name}</span>
              </label>
            </div>
          )}

          <div>
            <label htmlFor="assign-notes" className="form-label">Assignment Notes (Optional)</label>
            <input
              id="assign-notes"
              type="text"
              maxLength={300}
              value={assignNotes}
              onChange={(e) => setAssignNotes(e.target.value)}
              placeholder="e.g. AY 2026-27 Department Head order"
              className="w-full"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={assignBusy}
              onClick={() => setAssignTarget(null)}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              Cancel
            </button>
            <button type="submit" disabled={assignBusy} className="btn-fintech text-xs sm:text-sm">
              <span>{assignBusy ? 'Saving…' : 'Save Branch Assignment'}</span>
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Assignment History & Audit Trail Modal */}
      <ModalDialog
        open={Boolean(historyTarget)}
        onClose={() => setHistoryTarget(null)}
        title={`HOD History: ${historyTarget?.name ?? ''}`}
        maxWidthClass="max-w-3xl"
      >
        {historyError && <div role="alert" className="alert-error text-xs">{historyError}</div>}

        {historyLoading ? (
          <LoadingSkeleton rows={4} />
        ) : (
          <div className="space-y-5">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#475569] dark:text-[#B8C7E8] mb-2">
                Branch Assignment History
              </h3>
              {assignments.length === 0 ? (
                <p className="text-xs text-[#64748B] dark:text-[#8294BC]">No assignment history rows recorded yet.</p>
              ) : (
                <div tabIndex={0} role="region" aria-label="Branch assignment history" className="table-shell">
                  <table className="min-w-[560px]">
                    <caption className="sr-only">Branch assignment history for {historyTarget?.name ?? 'HOD'}</caption>
                    <thead>
                      <tr>
                        <th scope="col">Branch</th>
                        <th scope="col">State</th>
                        <th scope="col">Assigned At</th>
                        <th scope="col">Ended At</th>
                        <th scope="col">Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {assignments.map((a) => {
                        const br = branches.find((b) => b.id === a.branch_id);
                        return (
                          <tr key={a.id}>
                            <td className="font-semibold">
                              {br ? `${br.academic_level} · ${br.branch_name} (${br.branch_code})` : a.branch_id}
                            </td>
                            <td>
                              <span className={a.is_current ? 'badge-green' : 'badge-amber'}>
                                {a.is_current ? 'CURRENT' : 'HISTORICAL'}
                              </span>
                            </td>
                            <td className="text-xs tabular-nums">{formatDateTimeShort(a.assigned_at)}</td>
                            <td className="text-xs tabular-nums">{a.unassigned_at ? formatDateTimeShort(a.unassigned_at) : '—'}</td>
                            <td className="text-xs">{a.notes || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#475569] dark:text-[#B8C7E8] mb-2">
                Administrative Audit Log
              </h3>
              {auditLogs.length === 0 ? (
                <p className="text-xs text-[#64748B] dark:text-[#8294BC]">No audit actions logged yet.</p>
              ) : (
                <div tabIndex={0} role="region" aria-label="Administrative audit log" className="table-shell">
                  <table className="min-w-[560px]">
                    <caption className="sr-only">Administrative audit log for {historyTarget?.name ?? 'HOD'}</caption>
                    <thead>
                      <tr>
                        <th scope="col">Action</th>
                        <th scope="col">Performed By</th>
                        <th scope="col">Timestamp</th>
                        <th scope="col">Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditLogs.map((log) => (
                        <tr key={log.id}>
                          <td><span className="badge-amethyst">{log.action}</span></td>
                          <td className="text-xs">{log.actor_email || log.actor_id || 'System'}</td>
                          <td className="text-xs tabular-nums">{formatDateTimeShort(log.created_at)}</td>
                          <td className="max-w-xs text-xs text-[#475569] dark:text-[#B8C7E8]">
                            {formatAuditDetails(log.details)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </ModalDialog>

      <PasswordResetModal
        target={passwordResetTarget}
        onClose={() => setPasswordResetTarget(null)}
        onSuccess={async (target) => {
          setSuccess(
            `Password updated for HOD "${target.name}" (${target.email}). First-login password setup is required on next login.`
          );
          await loadData();
        }}
      />
    </div>
  );
};

export default HodsList;
