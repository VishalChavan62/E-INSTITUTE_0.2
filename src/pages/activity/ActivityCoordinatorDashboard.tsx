// src/pages/activity/ActivityCoordinatorDashboard.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { Activity, Calendar, PlusCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { sanitizeErrorMessage } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import { ActionTile, StatCard } from '../../components/ui/DashboardCard';
import { LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { NeonDonutCard, NeonHorizontalBarList, NeonVerticalBarChart } from '../../components/ui/NeonCharts';

interface ActivitySummaryRow {
  id: string;
  title: string;
  speaker_name: string | null;
  activity_date: string;
  target_branch: string | null;
  photo_urls: string[] | null;
}

const ActivityCoordinatorDashboard: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [activities, setActivities] = useState<ActivitySummaryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'ACTIVITY_COORDINATOR') return;
    const loadActivities = async () => {
      setLoading(true);
      setError(null);
      const { data, error: fetchErr } = await supabase
        .from('activities')
        .select('id,title,speaker_name,activity_date,target_branch,photo_urls')
        .order('activity_date', { ascending: false });

      if (fetchErr) setError(sanitizeErrorMessage(fetchErr, 'Failed to load activities.'));
      else setActivities((data ?? []) as ActivitySummaryRow[]);
      setLoading(false);
    };
    loadActivities();
  }, [role]);

  const actStats = useMemo(() => {
    const total = activities.length;
    const withPhotos = activities.filter((a) => Array.isArray(a.photo_urls) && a.photo_urls.length > 0).length;
    const withoutPhotos = Math.max(0, total - withPhotos);
    const totalPhotos = activities.reduce(
      (sum, a) => sum + (Array.isArray(a.photo_urls) ? a.photo_urls.length : 0),
      0
    );

    const monthMap = new Map<string, number>();
    const branchMap = new Map<string, number>();

    activities.forEach((a) => {
      const ym = String(a.activity_date ?? '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym)) {
        monthMap.set(ym, (monthMap.get(ym) ?? 0) + 1);
      }
      const br = String(a.target_branch ?? '').trim() || 'Institute-Wide';
      branchMap.set(br, (branchMap.get(br) ?? 0) + 1);
    });

    const monthBars = Array.from(monthMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-6)
      .map(([ym, cnt]) => {
        const dt = new Date(`${ym}-01T00:00:00`);
        const short = Number.isNaN(dt.getTime())
          ? ym
          : dt.toLocaleDateString('en-US', { month: 'short' });
        return {
          label: ym,
          shortLabel: short,
          value: cnt,
          hint: `${ym}: ${cnt} events`,
        };
      });

    const branchRows = Array.from(branchMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([branch, cnt], idx) => ({
        id: branch,
        label: branch,
        value: cnt,
        maxValue: Math.max(1, total),
        rightText: `${cnt} events`,
        accent: (idx === 0 ? 'cyan' : idx === 1 ? 'blue' : 'purple') as 'cyan' | 'blue' | 'purple',
      }));

    return {
      total,
      withPhotos,
      withoutPhotos,
      totalPhotos,
      monthBars,
      branchRows,
      recent: activities.slice(0, 5),
    };
  }, [activities]);

  if (role !== 'ACTIVITY_COORDINATOR') {
    return <p className="alert-error">Access denied. Activity Coordinators only.</p>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Activity Coordinator Dashboard"
        subtitle="Organize campus events, upload event photos, and generate activity reports."
      />

      {error && <div role="alert" className="alert-error">{error}</div>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total Activities / Events" value={loading ? '…' : actStats.total} accent="blue" hint="Recorded in portal" />
        <StatCard label="Events With Photos" value={loading ? '…' : actStats.withPhotos} accent="cyan" hint="Gallery verified" />
        <StatCard label="Total Event Photos" value={loading ? '…' : actStats.totalPhotos} accent="purple" hint="Uploaded snapshots" />
        <StatCard label="Branch Scopes" value={loading ? '…' : actStats.branchRows.length} accent="magenta" hint="Active target scopes" />
      </div>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-12">
          <div className="min-w-0 xl:col-span-4 card-fintech space-y-4">
            <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Monthly Event Cadence</h2>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">Recent months by recorded campus activity dates</p>
            </div>
            <NeonVerticalBarChart data={actStats.monthBars} primaryLabel="Events" emptyMessage="No activities recorded yet." />
          </div>

          <div className="min-w-0 xl:col-span-4">
            <NeonDonutCard
              title="Photo Documentation"
              centerValue={actStats.total}
              centerCaption="Events"
              badgeText={`${actStats.totalPhotos} Photos`}
              badgeAccent="cyan"
              segments={[
                { label: 'With Photos', value: actStats.withPhotos, accent: 'cyan' },
                { label: 'Text Only', value: actStats.withoutPhotos, accent: 'magenta' },
              ]}
            />
          </div>

          <div className="min-w-0 md:col-span-2 xl:col-span-4 card-fintech space-y-4">
            <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Events by Target Scope</h2>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">Distribution across departments &amp; campus-wide events</p>
            </div>
            <NeonHorizontalBarList rows={actStats.branchRows} emptyMessage="No events organized yet." />
          </div>
        </div>
      )}

      <div className="no-print grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ActionTile
          title="Add Activity / Event"
          description="Create new event with speaker, guest & photos"
          to="/activity-coordinator/add"
          icon={PlusCircle}
          accent="blue"
        />
        <ActionTile
          title="Activity List & Reports"
          description="Week-wise, semester-wise & downloadable reports"
          to="/activity-coordinator/activities"
          icon={Activity}
          accent="cyan"
        />
      </div>

      {!loading && actStats.recent.length > 0 && (
        <section className="card-fintech space-y-3" aria-label="Recent activities">
          <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
            <h2 className="section-title">Recent Campus Activities</h2>
            <Link to="/activity-coordinator/activities" className="btn-inline-action text-xs text-[#2563EB] dark:text-[#00E5FF]">
              Open All &rarr;
            </Link>
          </div>
          <ul className="divide-y divide-[#E2E8F0] dark:divide-[#3B82F6]/15">
            {actStats.recent.map((act) => (
              <li key={act.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-[#0B122C] dark:text-[#F4F7FF] truncate">{act.title}</div>
                  <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                    {act.speaker_name ? `Speaker: ${act.speaker_name} · ` : ''}
                    {act.target_branch || 'Institute-Wide'}
                  </div>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1.5 badge-cyan tabular-nums">
                  <Calendar className="h-3 w-3" aria-hidden="true" />
                  {act.activity_date}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};

export default ActivityCoordinatorDashboard;
