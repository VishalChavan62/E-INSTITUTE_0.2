// src/pages/lab/LabSystemsPage.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { FlaskConical, Monitor, RefreshCw } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { fetchBranchesSafe } from '../../lib/adminHelpers';
import {
  AllocatedLabInfo,
  fetchAllocatedLabsForAssistant,
} from '../../lib/labInventoryHelpers';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import LabSystemsGridPanel, {
  LabSystemsMigrationNotice,
} from '../../components/lab/LabSystemsGridPanel';

const LabSystemsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);

  const [labs, setLabs] = useState<AllocatedLabInfo[]>([]);
  const [selectedLabId, setSelectedLabId] = useState('');
  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAllocatedLabs = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    setError(null);

    const bRes = await fetchBranchesSafe();
    if (bRes.error) {
      setError(bRes.error);
      setLabs([]);
      setLoading(false);
      return;
    }

    const res = await fetchAllocatedLabsForAssistant(user.id, bRes.data);
    setMigrationPending(res.migrationPending);
    if (res.error) {
      setError(res.error);
      setLabs([]);
    } else {
      setLabs(res.labs);
      setSelectedLabId((prev) =>
        prev && res.labs.some((l) => l.id === prev) ? prev : res.labs[0]?.id ?? ''
      );
    }
    setLoading(false);
  }, [user?.id]);

  useEffect(() => {
    if (role === 'LAB_ASSISTANT') {
      loadAllocatedLabs();
    }
  }, [role, loadAllocatedLabs]);

  const handleCountChange = useCallback((targetLabId: string, nextCount: number) => {
    setLabs((prev) =>
      prev.map((lab) => (lab.id === targetLabId ? { ...lab, totalSystems: nextCount } : lab))
    );
  }, []);

  if (role !== 'LAB_ASSISTANT') {
    return <p role="alert" className="alert-error">Access denied. Lab Assistants only.</p>;
  }

  const selectedLab = labs.find((l) => l.id === selectedLabId) ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Lab Systems / PC Management"
        subtitle="Manage individual computers across your allocated laboratories and track independent System and Internet status."
        badge={<span className="badge-blue tabular-nums">{labs.length} allocated labs</span>}
        backTo="/lab-assistant"
        backLabel="Back to Dashboard"
        actions={
          <button
            type="button"
            onClick={loadAllocatedLabs}
            disabled={loading}
            className="btn-fintech-secondary text-xs sm:text-sm"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Reload Labs</span>
          </button>
        }
      />

      <LabSystemsMigrationNotice show={migrationPending} />

      {error && (
        <div role="alert" className="alert-error">
          {error}
        </div>
      )}

      {loading ? (
        <LoadingSkeleton rows={3} cardGrid />
      ) : labs.length === 0 ? (
        <EmptyState
          icon={FlaskConical}
          title="No allocated laboratories"
          message="Only laboratories assigned to your account by your HOD appear here. Contact your HOD to allocate lab access."
        />
      ) : (
        <>
          {/* Allocated Laboratory Selector Cards */}
          <section aria-label="Allocated laboratories" className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">Select Allocated Laboratory</h2>
              <div className="w-full sm:w-auto sm:min-w-[260px]">
                <label htmlFor="lab-sys-select" className="sr-only">
                  Select Allocated Laboratory
                </label>
                <select
                  id="lab-sys-select"
                  value={selectedLabId}
                  onChange={(e) => setSelectedLabId(e.target.value)}
                  className="w-full"
                >
                  {labs.map((lab) => (
                    <option key={lab.id} value={lab.id}>
                      {lab.name}
                      {lab.lab_code ? ` (${lab.lab_code})` : ''} · {lab.branchLabel} ({lab.totalSystems} PCs)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {labs.map((lab) => {
                const isSelected = lab.id === selectedLabId;
                return (
                  <button
                    key={lab.id}
                    type="button"
                    onClick={() => setSelectedLabId(lab.id)}
                    aria-pressed={isSelected}
                    className={`card-fintech text-left transition ${
                      isSelected
                        ? 'border-[#2563EB] bg-[#EFF6FF]/65 ring-2 ring-[#2563EB]/25 dark:border-[#00E5FF] dark:bg-[#111B40] dark:ring-[#00E5FF]/25'
                        : 'hover:border-[#2563EB]/50 dark:hover:border-[#00E5FF]/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-sm text-[#0B132B] dark:text-[#F4F7FF] truncate">
                            {lab.name}
                          </span>
                          {lab.lab_code && (
                            <span className="badge-neutral font-mono text-[10px]">
                              {lab.lab_code}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
                          {lab.branchLabel}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#93C5FD] bg-white px-2.5 py-1 text-xs font-bold tabular-nums text-[#1D4ED8] dark:border-[#00E5FF]/35 dark:bg-[#0B122C] dark:text-[#00E5FF]">
                        <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{lab.totalSystems}</span>
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-[#5F6F94] dark:text-[#8294BC]">
                      <span>{lab.location ? `Loc: ${lab.location}` : 'Location unspecified'}</span>
                      {lab.notes && <span className="truncate max-w-[180px]">{lab.notes}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Selected Lab Inventory Grid */}
          {selectedLab && (
            <LabSystemsGridPanel
              labId={selectedLab.id}
              labName={selectedLab.name}
              labCode={selectedLab.lab_code}
              labLocation={selectedLab.location}
              branchLabel={selectedLab.branchLabel}
              mode="manage"
              onCountChange={handleCountChange}
            />
          )}
        </>
      )}
    </div>
  );
};

export default LabSystemsPage;
