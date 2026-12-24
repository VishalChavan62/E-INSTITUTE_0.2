// src/pages/lab/LabAssistantDashboard.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, FlaskConical, Monitor } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { fetchLabComputerCountsByLabIds } from '../../lib/labInventoryHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import { ActionTile, StatCard } from '../../components/ui/DashboardCard';
import { NeonDonutCard, NeonHorizontalBarList } from '../../components/ui/NeonCharts';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const LabAssistantDashboard: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [assignedLabs, setAssignedLabs] = useState<any[]>([]);
  const [latestByLab, setLatestByLab] = useState<Record<string, any>>({});
  const [pcCountsByLab, setPcCountsByLab] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'LAB_ASSISTANT' || !user?.id) return;
    const loadDashboard = async () => {
      setLoading(true);
      setError(null);
      const allocRes = await supabase
        .from('lab_assistant_allocations')
        .select('id,notes,lab:lab_id(id,name,location)')
        .eq('lab_assistant_id', user.id);

      if (allocRes.error) {
        setError(sanitizeErrorMessage(allocRes.error, 'Failed to load assigned labs.'));
        setLoading(false);
        return;
      }

      const assigned = allocRes.data ?? [];
      setAssignedLabs(assigned);
      const labIds = assigned.map((a: any) => a.lab?.id).filter(Boolean);
      const [statusRes, pcCountRes] = labIds.length > 0
        ? await Promise.all([
          supabase
            .from('lab_status_logs')
            .select('lab_id,working_systems,non_working_systems,internet_status,live_status,updated_at')
            .in('lab_id', labIds)
            .order('updated_at', { ascending: false }),
          fetchLabComputerCountsByLabIds(labIds),
        ])
        : [{ data: [], error: null }, { counts: {}, migrationPending: false, error: null }];

      setPcCountsByLab(pcCountRes.counts);

      if (statusRes.error) {
        setError(sanitizeErrorMessage(statusRes.error, 'Failed to load lab status logs.'));
      } else {
        const map: Record<string, any> = {};
        (statusRes.data ?? []).forEach((log) => {
          if (!map[log.lab_id]) map[log.lab_id] = log;
        });
        setLatestByLab(map);
      }
      setLoading(false);
    };
    loadDashboard();
  }, [role, user?.id]);

  const labStats = useMemo(() => {
    let working = 0;
    let nonWorking = 0;
    let onlineCount = 0;
    const perLabRows = assignedLabs.map((alloc) => {
      const lab = alloc.lab;
      const latest = lab?.id ? latestByLab[lab.id] : null;
      const w = Number(latest?.working_systems ?? 0) || 0;
      const nw = Number(latest?.non_working_systems ?? 0) || 0;
      working += w;
      nonWorking += nw;
      const net = String(latest?.internet_status ?? '').toUpperCase();
      if (net === 'AVAILABLE' || net === 'ONLINE' || net === 'CONNECTED' || net === 'WORKING' || net === 'UP' || net === 'ACTIVE') {
        onlineCount += 1;
      }
      const cap = w + nw;
      return {
        id: String(alloc.id),
        label: String(lab?.name ?? 'Lab'),
        value: w,
        maxValue: Math.max(cap, 1),
        rightText: cap > 0 ? `${w}/${cap} ready` : 'No log yet',
        sublabel: lab?.location || 'Location unspecified',
        accent: (nw > 0 ? 'magenta' : 'cyan') as 'cyan' | 'magenta',
      };
    });
    return {
      totalLabs: assignedLabs.length,
      working,
      nonWorking,
      onlineCount,
      perLabRows,
    };
  }, [assignedLabs, latestByLab]);

  if (role !== 'LAB_ASSISTANT') {
    return <p className="alert-error">Access denied. Lab Assistants only.</p>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Lab Assistant Dashboard"
        subtitle="Monitor assigned laboratories, update live system status, and generate reports."
      />

      {error && <div role="alert" className="alert-error">{error}</div>}

      {!loading && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label="Assigned Labs" value={labStats.totalLabs} accent="blue" hint="HOD-allocated labs" />
          <StatCard label="Working Systems" value={labStats.working} accent="cyan" hint="Latest logged hardware" />
          <StatCard
            label="Non-Working Systems"
            value={labStats.nonWorking}
            accent={labStats.nonWorking > 0 ? 'magenta' : 'emerald'}
            hint={labStats.nonWorking > 0 ? 'Requires maintenance' : 'Zero hardware faults'}
          />
          <StatCard label="Online Labs" value={labStats.onlineCount} accent="purple" hint="Internet verified" />
        </div>
      )}

      {!loading && assignedLabs.length > 0 && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5 min-w-0">
            <NeonDonutCard
              title="Lab System Readiness"
              centerValue={labStats.working + labStats.nonWorking}
              centerCaption="Systems"
              badgeText={`${labStats.totalLabs} Labs`}
              badgeAccent="cyan"
              segments={[
                { label: 'Working Systems', value: labStats.working, accent: 'cyan' },
                { label: 'Non-Working Systems', value: labStats.nonWorking, accent: 'magenta' },
              ]}
            />
          </div>
          <div className="lg:col-span-7 min-w-0 card-fintech space-y-4">
            <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Per-Lab Working Capacity</h2>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                Active workstations reported in the latest lab status logs
              </p>
            </div>
            <NeonHorizontalBarList rows={labStats.perLabRows} emptyMessage="No system logs submitted yet." />
          </div>
        </div>
      )}

      <div className="no-print grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <ActionTile
          title="Lab Systems / PC Management"
          description="Register lab PCs and track system & internet status"
          to="/lab-assistant/systems"
          icon={Monitor}
          accent="cyan"
        />
        <ActionTile
          title="Update Live Lab Status"
          description="Update working systems, internet connectivity, and features"
          to="/lab-assistant/status"
          icon={FlaskConical}
          accent="blue"
        />
        <ActionTile
          title="Lab Reports"
          description="Day, week, semester & lab-wise reports"
          to="/lab-assistant/reports"
          icon={BarChart3}
          accent="purple"
        />
      </div>

      <div className="space-y-3">
        <h2 className="section-title">Assigned Labs (Allocated by HOD)</h2>
        {loading ? (
          <LoadingSkeleton rows={2} cardGrid />
        ) : assignedLabs.length === 0 ? (
          <EmptyState
            icon={FlaskConical}
            title="No assigned labs"
            message="No laboratories have been assigned to your account yet."
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {assignedLabs.map((alloc) => {
              const lab = alloc.lab;
              const latest = lab?.id ? latestByLab[lab.id] : null;
              return (
                <div key={alloc.id} className="card-fintech space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 break-words text-lg font-bold text-[#0B122C] dark:text-[#F4F7FF]">{lab?.name ?? '-'}</div>
                    {latest && (
                      <span
                        className={
                          latest.live_status === 'OPERATIONAL' || latest.live_status === 'AVAILABLE'
                            ? 'badge-green'
                            : latest.live_status === 'MAINTENANCE' || latest.live_status === 'OCCUPIED'
                              ? 'badge-amber'
                              : 'badge-rose'
                        }
                      >
                        {latest.live_status}
                      </span>
                    )}
                  </div>
                  <div className="text-sm text-[#475569] dark:text-[#B8C7E8]">
                    <span className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">Lab Information:</span>{' '}
                    {lab?.location || 'Location not specified'}
                    {alloc.notes ? ` — ${alloc.notes}` : ''}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-[#475569] dark:text-[#B8C7E8]">
                    <span>
                      <span className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">Assigned Lab Assistant:</span>{' '}
                      {user?.email ?? '-'}
                    </span>
                    {lab?.id && (
                      <span className="badge-neutral tabular-nums">
                        {pcCountsByLab[lab.id] ?? 0} PCs registered
                      </span>
                    )}
                  </div>
                  {latest && (
                    <div className="border-t border-[#E2E8F0] dark:border-[#3B82F6]/20 pt-2.5 flex flex-wrap items-center gap-3 text-xs font-semibold text-[#2563EB] dark:text-[#00E5FF] tabular-nums">
                      <span>Working: {latest.working_systems}</span>
                      <span>Non-Working: {latest.non_working_systems}</span>
                      <span>Internet: {latest.internet_status}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default LabAssistantDashboard;
