// src/components/lab/LabSystemsGridPanel.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Cpu,
  Edit2,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wifi,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { formatDateTimeShort } from '../../lib/adminHelpers';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import {
  COMMON_PC_REMARKS,
  computeLabInventoryStats,
  ComputerFilterKey,
  createLabComputer,
  deleteLabComputer,
  fetchLabComputers,
  filterLabComputers,
  InternetStatus,
  LAB_SYSTEMS_MIGRATION_FILE,
  LabComputerRow,
  normalizePcNumber,
  sortComputersNaturally,
  suggestNextPcNumber,
  SystemStatus,
  updateLabComputer,
  validatePcNumberInput,
} from '../../lib/labInventoryHelpers';
import ModalDialog from '../ui/ModalDialog';
import ConfirmDialog from '../ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../ui/FeedbackStates';

const PAGE_SIZE = 24;

export interface LabSystemsGridPanelProps {
  labId: string;
  labName: string;
  labCode?: string | null;
  labLocation?: string | null;
  branchLabel?: string | null;
  mode?: 'manage' | 'readonly';
  compactHeader?: boolean;
  onCountChange?: (labId: string, count: number) => void;
}

export const LabSystemsMigrationNotice: React.FC<{ show: boolean }> = ({ show }) => {
  if (!show) return null;
  return (
    <div role="status" className="alert-warn text-xs sm:text-sm">
      <p className="font-semibold">Lab Systems Inventory Migration Required</p>
      <p className="mt-1">
        Run <code className="font-mono font-semibold">{LAB_SYSTEMS_MIGRATION_FILE}</code> in the Supabase SQL Editor to
        initialize the per-computer inventory table (<code className="font-mono">public.lab_computers</code>) and RLS
        policies.
      </p>
    </div>
  );
};

interface FormState {
  pc_number: string;
  computer_name: string;
  asset_id: string;
  configuration: string;
  system_status: SystemStatus;
  internet_status: InternetStatus;
  remarks: string;
}

const EMPTY_FORM: FormState = {
  pc_number: 'PC-01',
  computer_name: '',
  asset_id: '',
  configuration: '',
  system_status: 'WORKING',
  internet_status: 'AVAILABLE',
  remarks: '',
};

export const LabSystemsGridPanel: React.FC<LabSystemsGridPanelProps> = ({
  labId,
  labName,
  labCode,
  labLocation,
  branchLabel,
  mode = 'manage',
  compactHeader = false,
  onCountChange,
}) => {
  const canManage = mode === 'manage';

  const [computers, setComputers] = useState<LabComputerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [migrationPending, setMigrationPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [filterKey, setFilterKey] = useState<ComputerFilterKey>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 180);
  const [page, setPage] = useState(1);

  // Per-PC status mutation locks (allows different PCs/users concurrently while blocking double-clicks per card)
  const [updatingIds, setUpdatingIds] = useState<Record<string, boolean>>({});
  const updatingIdsRef = useRef<Set<string>>(new Set());

  // Add / Edit Modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingPc, setEditingPc] = useState<LabComputerRow | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingForm, setSavingForm] = useState(false);
  const formSubmitLockRef = useRef(false);

  // Delete Confirm state
  const [deleteTarget, setDeleteTarget] = useState<LabComputerRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteLockRef = useRef(false);

  const onCountChangeRef = useRef(onCountChange);
  onCountChangeRef.current = onCountChange;
  const loadSeqRef = useRef(0);

  const loadComputers = useCallback(
    async (manual = false) => {
      const seq = ++loadSeqRef.current;
      if (!labId) {
        setComputers([]);
        setLoading(false);
        return;
      }
      if (manual) setRefreshing(true);
      else setLoading(true);
      setError(null);

      const res = await fetchLabComputers(labId);
      if (seq !== loadSeqRef.current) return;
      setMigrationPending(res.migrationPending);
      if (res.error) {
        setError(res.error);
        setComputers([]);
      } else {
        setComputers(res.data);
        onCountChangeRef.current?.(labId, res.data.length);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [labId]
  );

  useEffect(() => {
    setFilterKey('ALL');
    setSearchQuery('');
    setPage(1);
    setSuccess(null);
    setError(null);
    loadComputers(false);
  }, [labId, loadComputers]);

  useEffect(() => {
    setPage(1);
  }, [filterKey, debouncedSearchQuery]);

  const stats = useMemo(() => computeLabInventoryStats(computers), [computers]);
  const filteredComputers = useMemo(
    () => filterLabComputers(computers, filterKey, debouncedSearchQuery),
    [computers, filterKey, debouncedSearchQuery]
  );

  const totalPages = Math.max(1, Math.ceil(filteredComputers.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedComputers = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredComputers.slice(start, start + PAGE_SIZE);
  }, [filteredComputers, safePage]);

  const openAddModal = () => {
    if (!canManage || migrationPending) return;
    const suggested = suggestNextPcNumber(computers.map((c) => c.pc_number));
    setEditingPc(null);
    setForm({
      ...EMPTY_FORM,
      pc_number: suggested,
    });
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (pc: LabComputerRow) => {
    if (!canManage || migrationPending) return;
    setEditingPc(pc);
    setForm({
      pc_number: pc.pc_number,
      computer_name: pc.computer_name ?? '',
      asset_id: pc.asset_id ?? '',
      configuration: pc.configuration ?? '',
      system_status: pc.system_status,
      internet_status: pc.internet_status,
      remarks: pc.remarks ?? '',
    });
    setFormError(null);
    setFormOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || formSubmitLockRef.current || savingForm) return;

    const pcCheck = validatePcNumberInput(form.pc_number);
    if (!pcCheck.valid) {
      setFormError(pcCheck.error || 'PC / System Number is required.');
      return;
    }

    const normalizedTarget = normalizePcNumber(pcCheck.value).toLowerCase();
    const clientDup = computers.find(
      (c) =>
        normalizePcNumber(c.pc_number).toLowerCase() === normalizedTarget &&
        c.id !== editingPc?.id
    );
    if (clientDup) {
      setFormError(`PC number "${pcCheck.value}" already exists in ${labName}. Choose a different number.`);
      return;
    }

    formSubmitLockRef.current = true;
    setSavingForm(true);
    setFormError(null);
    setError(null);
    setSuccess(null);

    try {
      if (editingPc) {
        const res = await updateLabComputer(editingPc.id, {
          pc_number: pcCheck.value,
          computer_name: form.computer_name,
          asset_id: form.asset_id,
          configuration: form.configuration,
          system_status: form.system_status,
          internet_status: form.internet_status,
          remarks: form.remarks,
        });

        if (res.migrationPending) setMigrationPending(true);
        if (res.error || !res.data) {
          setFormError(res.error || 'Failed to update system.');
          if (res.isDuplicate) await loadComputers(true);
          return;
        }

        const updatedRow = res.data;
        setComputers((prev) => {
          const next = sortComputersNaturally(prev.map((item) => (item.id === updatedRow.id ? updatedRow : item)));
          onCountChangeRef.current?.(labId, next.length);
          return next;
        });
        setFormOpen(false);
        setEditingPc(null);
        setSuccess(`${updatedRow.pc_number} updated cleanly.`);
      } else {
        const res = await createLabComputer({
          lab_id: labId,
          pc_number: pcCheck.value,
          computer_name: form.computer_name,
          asset_id: form.asset_id,
          configuration: form.configuration,
          system_status: form.system_status,
          internet_status: form.internet_status,
          remarks: form.remarks,
        });

        if (res.migrationPending) setMigrationPending(true);
        if (res.error || !res.data) {
          setFormError(res.error || 'Failed to register system.');
          if (res.isDuplicate) {
            await loadComputers(true);
          }
          return;
        }

        const inserted = res.data;
        setComputers((prev) => {
          const next = sortComputersNaturally([...prev, inserted]);
          onCountChangeRef.current?.(labId, next.length);
          return next;
        });
        setFormOpen(false);
        setSuccess(`${inserted.pc_number} added to ${labName}.`);
      }
    } finally {
      formSubmitLockRef.current = false;
      setSavingForm(false);
    }
  };

  /** Independent quick toggle for System Status or Internet Status with optimistic rollback. */
  const handleQuickStatusUpdate = async (
    pc: LabComputerRow,
    patch: { system_status?: SystemStatus; internet_status?: InternetStatus }
  ) => {
    if (!canManage || updatingIdsRef.current.has(pc.id)) return;
    if (
      (patch.system_status && patch.system_status === pc.system_status) ||
      (patch.internet_status && patch.internet_status === pc.internet_status)
    ) {
      return;
    }

    updatingIdsRef.current.add(pc.id);
    setUpdatingIds((prev) => ({ ...prev, [pc.id]: true }));
    setError(null);
    setSuccess(null);

    const snapshot = pc;
    // Optimistic card update
    setComputers((prev) =>
      prev.map((item) =>
        item.id === pc.id
          ? {
              ...item,
              ...patch,
            }
          : item
      )
    );

    try {
      const res = await updateLabComputer(pc.id, patch);
      if (res.migrationPending) setMigrationPending(true);

      if (res.error || !res.data) {
        // Exact rollback on failure
        setComputers((prev) => prev.map((item) => (item.id === pc.id ? snapshot : item)));
        setError(res.error || `Failed to update ${pc.pc_number}.`);
        return;
      }

      const saved = res.data;
      setComputers((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
      const changedLabel = patch.system_status
        ? `System Status -> ${saved.system_status === 'WORKING' ? 'Working' : 'Not Working'}`
        : `Internet -> ${saved.internet_status === 'AVAILABLE' ? 'Available' : 'Not Available'}`;
      setSuccess(`${saved.pc_number}: ${changedLabel}`);
    } finally {
      updatingIdsRef.current.delete(pc.id);
      setUpdatingIds((prev) => {
        const next = { ...prev };
        delete next[pc.id];
        return next;
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!canManage || !deleteTarget || deleteLockRef.current || deleting) return;
    deleteLockRef.current = true;
    setDeleting(true);
    setDeleteError(null);
    setError(null);
    setSuccess(null);

    try {
      const target = deleteTarget;
      const res = await deleteLabComputer(target.id);
      if (!res.ok) {
        setDeleteError(res.error || 'Failed to delete system.');
        return;
      }

      setComputers((prev) => {
        const next = prev.filter((item) => item.id !== target.id);
        onCountChangeRef.current?.(labId, next.length);
        return next;
      });
      setDeleteTarget(null);
      setSuccess(`${target.pc_number} removed from ${labName}.`);
    } finally {
      deleteLockRef.current = false;
      setDeleting(false);
    }
  };

  const filterChips: { key: ComputerFilterKey; label: string; count: number; tone?: string }[] = [
    { key: 'ALL', label: 'All Systems', count: stats.total },
    { key: 'WORKING', label: 'Working', count: stats.working, tone: 'emerald' },
    { key: 'NOT_WORKING', label: 'Not Working', count: stats.notWorking, tone: 'rose' },
    { key: 'INTERNET_AVAILABLE', label: 'Internet Available', count: stats.internetAvailable, tone: 'emerald' },
    { key: 'INTERNET_NOT_AVAILABLE', label: 'Internet Not Available', count: stats.internetNotAvailable, tone: 'rose' },
  ];

  return (
    <div className="space-y-4">
      <LabSystemsMigrationNotice show={migrationPending} />

      {/* Selected Lab Header Bar */}
      <div className="card-fintech space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            {!compactHeader && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="badge-blue">Lab Inventory</span>
                {labCode && <span className="badge-neutral font-mono">Lab {labCode}</span>}
                {branchLabel && <span className="badge-cyan">{branchLabel}</span>}
              </div>
            )}
            <h2 className="section-title text-base sm:text-lg truncate">{labName}</h2>
            <p className="text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
              {[
                labCode ? `Lab Number: ${labCode}` : null,
                labLocation ? `Location: ${labLocation}` : 'Location: Unspecified',
                canManage
                  ? 'Manual status inspection · Independent System & Internet tracking'
                  : 'Read-only branch inventory view · Manual inspection records',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadComputers(true)}
              disabled={loading || refreshing}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            {canManage && (
              <button
                type="button"
                onClick={openAddModal}
                disabled={loading || migrationPending}
                className="btn-fintech text-xs sm:text-sm"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Add System</span>
              </button>
            )}
          </div>
        </div>

        {/* Summary Counters (Calculated strictly from all registered lab records) */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
          <div className="rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#3E4C6E] dark:text-[#B8C7E8]">
              Total Systems
            </div>
            <div className="mt-1 text-xl font-bold tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
              {stats.total}
            </div>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 dark:border-emerald-500/30 dark:bg-emerald-950/25">
            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
              Working Systems
            </div>
            <div className="mt-1 text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {stats.working}
            </div>
          </div>
          <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3 dark:border-rose-500/30 dark:bg-rose-950/25">
            <div className="text-[11px] font-bold uppercase tracking-wider text-rose-800 dark:text-rose-300">
              Not Working
            </div>
            <div className="mt-1 text-xl font-bold tabular-nums text-rose-700 dark:text-rose-400">
              {stats.notWorking}
            </div>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 dark:border-emerald-500/30 dark:bg-emerald-950/25">
            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
              Internet Available
            </div>
            <div className="mt-1 text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {stats.internetAvailable}
            </div>
          </div>
          <div className="col-span-2 sm:col-span-1 rounded-xl border border-rose-200 bg-rose-50/70 p-3 dark:border-rose-500/30 dark:bg-rose-950/25">
            <div className="text-[11px] font-bold uppercase tracking-wider text-rose-800 dark:text-rose-300">
              Internet Not Avail.
            </div>
            <div className="mt-1 text-xl font-bold tabular-nums text-rose-700 dark:text-rose-400">
              {stats.internetNotAvailable}
            </div>
          </div>
        </div>

        {/* Independent Filter Buttons & Search */}
        <div className="flex flex-col gap-3 border-t border-[#D4E0F4]/80 pt-3.5 xl:flex-row xl:items-center xl:justify-between dark:border-[#3B82F6]/20">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter laboratory systems">
            {filterChips.map((chip) => {
              const active = filterKey === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setFilterKey(chip.key)}
                  aria-pressed={active}
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'bg-[#2563EB] text-white shadow-glass-sm dark:bg-[#2979FF] dark:ring-1 dark:ring-[#00E5FF]/50'
                      : 'border border-[#D4E0F4] bg-[#F2F6FC] text-[#3E4C6E] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-white'
                  }`}
                >
                  <span>{chip.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                      active
                        ? 'bg-white/20 text-white'
                        : chip.tone === 'emerald'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                          : chip.tone === 'rose'
                            ? 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300'
                            : 'bg-white text-[#1E3A8A] dark:bg-[#0B122C] dark:text-[#93C5FD]'
                    }`}
                  >
                    {chip.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full xl:max-w-xs">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F6F94] dark:text-[#8294BC]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search PC-01, asset ID, remark..."
              aria-label="Search registered systems"
              className="w-full !pl-9"
            />
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="alert-error">
          {error}
        </div>
      )}
      {success && (
        <div role="status" className="alert-success">
          {success}
        </div>
      )}

      {/* PC Card Grid */}
      {loading ? (
        <LoadingSkeleton rows={4} cardGrid />
      ) : computers.length === 0 ? (
        <EmptyState
          icon={Monitor}
          title="No computers registered in this lab"
          message={
            canManage
              ? `Click "Add System" above to register PCs in ${labName} and track system and internet status.`
              : `No computers have been registered in ${labName} yet.`
          }
          action={
            canManage && !migrationPending ? (
              <button type="button" onClick={openAddModal} className="btn-fintech text-xs sm:text-sm">
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Add First System</span>
              </button>
            ) : undefined
          }
        />
      ) : filteredComputers.length === 0 ? (
        <EmptyState
          icon={Monitor}
          title="No matching systems"
          message="No registered PCs match the selected filter or search text."
          action={
            <button
              type="button"
              onClick={() => {
                setFilterKey('ALL');
                setSearchQuery('');
              }}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              Reset Filter
            </button>
          }
          compact
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {pagedComputers.map((pc) => {
              const isWorking = pc.system_status === 'WORKING';
              const isNetOk = pc.internet_status === 'AVAILABLE';
              const isUpdating = Boolean(updatingIds[pc.id]);

              return (
                <article
                  key={pc.id}
                  data-testid={`pc-card-${pc.pc_number}`}
                  className={`card-fintech flex flex-col justify-between gap-3.5 transition ${
                    !isWorking
                      ? 'border-rose-300/80 dark:border-rose-500/40'
                      : !isNetOk
                        ? 'border-amber-300/80 dark:border-amber-500/40'
                        : ''
                  }`}
                >
                  {/* Card Top: PC Number + Metadata + Edit/Delete */}
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#EFF6FF] px-2.5 py-1 font-mono text-sm font-bold text-[#1D4ED8] dark:bg-[#2979FF]/20 dark:text-[#00E5FF]">
                            <Monitor className="h-4 w-4 shrink-0" aria-hidden="true" />
                            <span>{pc.pc_number}</span>
                          </span>
                          <span className="text-[11px] font-medium text-[#5F6F94] dark:text-[#8294BC]">
                            {pc.status_source === 'TELEMETRY' ? 'Telemetry' : 'Manual check'}
                          </span>
                        </div>
                        {pc.computer_name && (
                          <div className="mt-1.5 truncate text-sm font-semibold text-[#0B132B] dark:text-[#F4F7FF]">
                            {pc.computer_name}
                          </div>
                        )}
                      </div>

                      {canManage && (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditModal(pc)}
                            disabled={isUpdating}
                            aria-label={`Edit ${pc.pc_number}`}
                            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#2563EB] transition hover:bg-[#EFF6FF] disabled:opacity-40 dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                            title="Edit details & remarks"
                          >
                            <Edit2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget(pc);
                            }}
                            disabled={isUpdating}
                            aria-label={`Delete ${pc.pc_number}`}
                            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-rose-600 transition hover:bg-rose-50 disabled:opacity-40 dark:text-rose-400 dark:hover:bg-rose-950/40"
                            title="Delete system"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </div>

                    {(pc.asset_id || pc.configuration) && (
                      <div className="space-y-0.5 text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
                        {pc.asset_id && (
                          <div>
                            <span className="font-semibold">Asset ID:</span>{' '}
                            <span className="font-mono">{pc.asset_id}</span>
                          </div>
                        )}
                        {pc.configuration && (
                          <div className="flex items-start gap-1">
                            <Cpu className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5F6F94]" aria-hidden="true" />
                            <span>{pc.configuration}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Independent Status Badges */}
                    <div className="grid grid-cols-1 gap-2 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF] p-2.5 dark:border-[#3B82F6]/20 dark:bg-[#080F26]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#3E4C6E] dark:text-[#B8C7E8]">
                          System Status
                        </span>
                        <span className={isWorking ? 'badge-green' : 'badge-rose'}>
                          {isWorking ? (
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>{isWorking ? 'Working' : 'Not Working'}</span>
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#3E4C6E] dark:text-[#B8C7E8]">
                          Internet Status
                        </span>
                        <span className={isNetOk ? 'badge-green' : 'badge-rose'}>
                          {isNetOk ? (
                            <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>{isNetOk ? 'Available' : 'Not Available'}</span>
                        </span>
                      </div>
                    </div>

                    {/* Remarks / Issue Indicator */}
                    {pc.remarks && (
                      <div
                        className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                          !isWorking || !isNetOk
                            ? 'border-rose-200 bg-rose-50/75 text-rose-900 dark:border-rose-500/30 dark:bg-rose-950/35 dark:text-rose-200'
                            : 'border-amber-200 bg-amber-50/75 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200'
                        }`}
                      >
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="break-words">
                          <strong>Remark:</strong> {pc.remarks}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Card Footer: Quick Independent Toggles (Manage Mode) + Last Updated Timestamp */}
                  <div className="space-y-2.5 border-t border-[#E5ECF8] pt-3 dark:border-[#3B82F6]/20">
                    {canManage && (
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#5F6F94] dark:text-[#8294BC]">
                            System
                          </span>
                          <div className="grid grid-cols-2 gap-1">
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => handleQuickStatusUpdate(pc, { system_status: 'WORKING' })}
                              className={`min-h-[34px] rounded-lg px-1.5 text-[11px] font-semibold transition ${
                                isWorking
                                  ? 'bg-emerald-600 text-white shadow-sm'
                                  : 'border border-[#D4E0F4] bg-white text-[#3E4C6E] hover:border-emerald-400 dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                              }`}
                            >
                              Work
                            </button>
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => handleQuickStatusUpdate(pc, { system_status: 'NOT_WORKING' })}
                              className={`min-h-[34px] rounded-lg px-1.5 text-[11px] font-semibold transition ${
                                !isWorking
                                  ? 'bg-rose-600 text-white shadow-sm'
                                  : 'border border-[#D4E0F4] bg-white text-[#3E4C6E] hover:border-rose-400 dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                              }`}
                            >
                              Fault
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#5F6F94] dark:text-[#8294BC]">
                            Internet
                          </span>
                          <div className="grid grid-cols-2 gap-1">
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => handleQuickStatusUpdate(pc, { internet_status: 'AVAILABLE' })}
                              className={`min-h-[34px] rounded-lg px-1.5 text-[11px] font-semibold transition ${
                                isNetOk
                                  ? 'bg-emerald-600 text-white shadow-sm'
                                  : 'border border-[#D4E0F4] bg-white text-[#3E4C6E] hover:border-emerald-400 dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                              }`}
                            >
                              Avail
                            </button>
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => handleQuickStatusUpdate(pc, { internet_status: 'NOT_AVAILABLE' })}
                              className={`min-h-[34px] rounded-lg px-1.5 text-[11px] font-semibold transition ${
                                !isNetOk
                                  ? 'bg-rose-600 text-white shadow-sm'
                                  : 'border border-[#D4E0F4] bg-white text-[#3E4C6E] hover:border-rose-400 dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                              }`}
                            >
                              Down
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5F6F94] dark:text-[#8294BC]">
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>Updated {formatDateTimeShort(pc.updated_at)}</span>
                      </span>
                      {canManage && (
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={() => openEditModal(pc)}
                          className="font-semibold text-[#2563EB] hover:underline disabled:opacity-50 dark:text-[#00E5FF]"
                        >
                          {isUpdating ? 'Saving…' : 'Update / Remark'}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Client Pagination for Large Labs */}
          {totalPages > 1 && (
            <div className="card-fintech flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="text-xs text-[#3E4C6E] dark:text-[#B8C7E8] tabular-nums">
                Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredComputers.length)} of{' '}
                {filteredComputers.length} systems
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="btn-fintech-secondary min-h-[38px] px-3 py-1.5 text-xs"
                >
                  Previous
                </button>
                <span className="text-xs font-semibold tabular-nums text-[#0B132B] dark:text-[#F4F7FF]">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="btn-fintech-secondary min-h-[38px] px-3 py-1.5 text-xs"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Add / Edit System & Status Modal */}
      {canManage && (
        <ModalDialog
          open={formOpen}
          onClose={() => {
            if (!savingForm) setFormOpen(false);
          }}
          title={editingPc ? `Update System · ${editingPc.pc_number}` : `Add System to ${labName}`}
          subtitle="System Status and Internet Status operate independently based on manual inspection."
          maxWidthClass="max-w-xl"
          preventClose={savingForm}
        >
          <form onSubmit={handleSaveForm} className="space-y-4">
            {formError && (
              <div role="alert" className="alert-error text-xs sm:text-sm">
                {formError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="pc-number-input" className="form-label">
                  PC / System Number *
                </label>
                <input
                  id="pc-number-input"
                  type="text"
                  required
                  maxLength={50}
                  placeholder="e.g. PC-01"
                  value={form.pc_number}
                  onChange={(e) => setForm((prev) => ({ ...prev, pc_number: e.target.value }))}
                  className="w-full font-mono"
                />
                {!editingPc && (
                  <p className="mt-1 text-[11px] text-[#5F6F94] dark:text-[#8294BC]">
                    Auto-suggested next available number (editable).
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="pc-name-input" className="form-label">
                  Computer Name (Optional)
                </label>
                <input
                  id="pc-name-input"
                  type="text"
                  maxLength={100}
                  placeholder="e.g. LAB1-WS01"
                  value={form.computer_name}
                  onChange={(e) => setForm((prev) => ({ ...prev, computer_name: e.target.value }))}
                  className="w-full"
                />
              </div>

              <div>
                <label htmlFor="pc-asset-input" className="form-label">
                  Asset ID (Optional)
                </label>
                <input
                  id="pc-asset-input"
                  type="text"
                  maxLength={80}
                  placeholder="e.g. AST-COMP-101"
                  value={form.asset_id}
                  onChange={(e) => setForm((prev) => ({ ...prev, asset_id: e.target.value }))}
                  className="w-full font-mono"
                />
              </div>

              <div>
                <label htmlFor="pc-config-input" className="form-label">
                  Processor / Configuration (Optional)
                </label>
                <input
                  id="pc-config-input"
                  type="text"
                  maxLength={300}
                  placeholder="e.g. i5 12th Gen, 16GB RAM, SSD"
                  value={form.configuration}
                  onChange={(e) => setForm((prev) => ({ ...prev, configuration: e.target.value }))}
                  className="w-full"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <span className="form-label">System Status *</span>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="System Status">
                  <button
                    type="button"
                    aria-pressed={form.system_status === 'WORKING'}
                    onClick={() => setForm((prev) => ({ ...prev, system_status: 'WORKING' }))}
                    className={`min-h-[42px] rounded-xl border px-3 text-xs font-semibold transition ${
                      form.system_status === 'WORKING'
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-[#D4E0F4] bg-[#F2F6FC] text-[#3E4C6E] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                    }`}
                  >
                    Working
                  </button>
                  <button
                    type="button"
                    aria-pressed={form.system_status === 'NOT_WORKING'}
                    onClick={() => setForm((prev) => ({ ...prev, system_status: 'NOT_WORKING' }))}
                    className={`min-h-[42px] rounded-xl border px-3 text-xs font-semibold transition ${
                      form.system_status === 'NOT_WORKING'
                        ? 'border-rose-600 bg-rose-600 text-white'
                        : 'border-[#D4E0F4] bg-[#F2F6FC] text-[#3E4C6E] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                    }`}
                  >
                    Not Working
                  </button>
                </div>
              </div>

              <div>
                <span className="form-label">Internet Status *</span>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Internet Status">
                  <button
                    type="button"
                    aria-pressed={form.internet_status === 'AVAILABLE'}
                    onClick={() => setForm((prev) => ({ ...prev, internet_status: 'AVAILABLE' }))}
                    className={`min-h-[42px] rounded-xl border px-3 text-xs font-semibold transition ${
                      form.internet_status === 'AVAILABLE'
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-[#D4E0F4] bg-[#F2F6FC] text-[#3E4C6E] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                    }`}
                  >
                    Available
                  </button>
                  <button
                    type="button"
                    aria-pressed={form.internet_status === 'NOT_AVAILABLE'}
                    onClick={() => setForm((prev) => ({ ...prev, internet_status: 'NOT_AVAILABLE' }))}
                    className={`min-h-[42px] rounded-xl border px-3 text-xs font-semibold transition ${
                      form.internet_status === 'NOT_AVAILABLE'
                        ? 'border-rose-600 bg-rose-600 text-white'
                        : 'border-[#D4E0F4] bg-[#F2F6FC] text-[#3E4C6E] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                    }`}
                  >
                    Not Available
                  </button>
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="pc-remarks-input" className="form-label">
                Remarks / Issue Details (Optional)
              </label>
              <textarea
                id="pc-remarks-input"
                rows={3}
                maxLength={500}
                placeholder="Enter hardware or network fault details (e.g., Keyboard not working, LAN cable disconnected...)"
                value={form.remarks}
                onChange={(e) => setForm((prev) => ({ ...prev, remarks: e.target.value }))}
                className="w-full"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {COMMON_PC_REMARKS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() =>
                      setForm((prev) => {
                        const existing = prev.remarks.trim();
                        if (!existing) return { ...prev, remarks: preset };
                        if (existing.toLowerCase().includes(preset.toLowerCase())) return prev;
                        return { ...prev, remarks: `${existing} ${preset}`.slice(0, 500) };
                      })
                    }
                    className="rounded-lg border border-[#D4E0F4] bg-[#F2F6FC] px-2.5 py-1 text-[11px] font-medium text-[#3E4C6E] transition hover:border-[#2563EB]/50 hover:text-[#1D4ED8] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]"
                  >
                    + {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={savingForm}
                onClick={() => setFormOpen(false)}
                className="btn-fintech-secondary text-xs sm:text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingForm}
                className="btn-fintech text-xs sm:text-sm"
              >
                {savingForm ? 'Saving…' : editingPc ? 'Save Changes' : 'Register System'}
              </button>
            </div>
          </form>
        </ModalDialog>
      )}

      {/* Delete Confirmation Dialog */}
      {canManage && (
        <ConfirmDialog
          open={Boolean(deleteTarget)}
          title="Delete System Record"
          message={`Are you sure you want to delete "${deleteTarget?.pc_number ?? 'this system'}" from "${labName}"? This action cannot be undone.`}
          confirmLabel="Delete System"
          variant="danger"
          loading={deleting}
          error={deleteError}
          onClose={() => {
            setDeleteTarget(null);
            setDeleteError(null);
          }}
          onConfirm={handleConfirmDelete}
        />
      )}
    </div>
  );
};

export default LabSystemsGridPanel;
