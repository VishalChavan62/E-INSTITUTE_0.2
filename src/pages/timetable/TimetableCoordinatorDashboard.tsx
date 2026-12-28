// src/pages/timetable/TimetableCoordinatorDashboard.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, SlidersHorizontal, UserCog } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { sanitizeErrorMessage } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import { ActionTile, StatCard } from '../../components/ui/DashboardCard';
import { LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { NeonDonutCard, NeonHorizontalBarList, NeonVerticalBarChart } from '../../components/ui/NeonCharts';

interface TimetableSummaryRow {
  id: string;
  day_of_week: string | null;
  branch: string | null;
  semester: number | null;
  adjusted_at: string | null;
  original_faculty_id: string | null;
}

const WEEK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const TimetableCoordinatorDashboard: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [slots, setSlots] = useState<TimetableSummaryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'TIME_TABLE_COORDINATOR') return;
    const loadStats = async () => {
      setLoading(true);
      setError(null);
      const { data, error: fetchErr } = await supabase
        .from('timetables')
        .select('id,day_of_week,branch,semester,adjusted_at,original_faculty_id')
        .range(0, 1999);

      if (fetchErr) {
        setError(sanitizeErrorMessage(fetchErr, 'Failed to load timetable stats.'));
      } else {
        setSlots((data ?? []) as TimetableSummaryRow[]);
      }
      setLoading(false);
    };
    loadStats();
  }, [role]);

  const ttStats = useMemo(() => {
    const totalSlots = slots.length;
    const adjustedCount = slots.filter((s) => Boolean(s.adjusted_at || s.original_faculty_id)).length;
    const regularCount = Math.max(0, totalSlots - adjustedCount);
    const branchCounts = new Map<string, number>();
    const dayCounts = new Map<string, number>();

    slots.forEach((s) => {
      const br = String(s.branch ?? 'Unassigned').trim() || 'Unassigned';
      branchCounts.set(br, (branchCounts.get(br) ?? 0) + 1);
      const day = String(s.day_of_week ?? '').trim();
      if (day) dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
    });

    const dayBars = WEEK_DAYS.map((day) => ({
      label: day,
      shortLabel: day.slice(0, 3),
      value: dayCounts.get(day) ?? 0,
      hint: `${day}: ${dayCounts.get(day) ?? 0} scheduled lectures`,
    }));

    const branchRows = Array.from(branchCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([branch, count], idx) => ({
        id: branch,
        label: branch,
        value: count,
        maxValue: Math.max(1, totalSlots),
        rightText: `${count} slots`,
        accent: (idx === 0 ? 'cyan' : idx === 1 ? 'blue' : 'purple') as 'cyan' | 'blue' | 'purple',
      }));

    return {
      totalSlots,
      adjustedCount,
      regularCount,
      branchesCovered: branchCounts.size,
      dayBars,
      branchRows,
    };
  }, [slots]);

  if (role !== 'TIME_TABLE_COORDINATOR') {
    return <p className="alert-error">Access denied. Time Table Coordinators only.</p>;
  }

  const cards = [
    { name: 'Timetable Creation & Management', desc: 'Create & manage class/branch/semester slots', path: '/timetable-coordinator/manage', icon: Calendar, accent: 'blue' as const },
    { name: 'Faculty Adjustment Management', desc: 'Assign replacement faculty per lecture', path: '/timetable-coordinator/adjustments', icon: UserCog, accent: 'magenta' as const },
    { name: 'Timetable Views', desc: 'Class-wise, branch-wise & semester-wise views', path: '/timetable-coordinator/views', icon: SlidersHorizontal, accent: 'cyan' as const },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Time Table Coordinator Dashboard"
        subtitle="Create class timetables, assign faculty, and manage lecture adjustments."
      />

      {error && <div role="alert" className="alert-error">{error}</div>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total Timetable Lectures" value={loading ? '…' : ttStats.totalSlots} accent="blue" hint="Scheduled weekly slots" />
        <StatCard label="Regular Faculty Slots" value={loading ? '…' : ttStats.regularCount} accent="cyan" hint="Primary assignments" />
        <StatCard
          label="Legacy Pre-042 Overrides"
          value={loading ? '…' : ttStats.adjustedCount}
          accent={ttStats.adjustedCount > 0 ? 'magenta' : 'emerald'}
          hint="Historic 007 in-place markers"
        />
        <StatCard label="Branches Scheduled" value={loading ? '…' : ttStats.branchesCovered} accent="purple" hint="Active timetable branches" />
      </div>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-12">
          <div className="min-w-0 xl:col-span-4 card-fintech space-y-4">
            <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Weekly Lecture Distribution</h2>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">Scheduled timetable volume across Monday–Saturday</p>
            </div>
            <NeonVerticalBarChart data={ttStats.dayBars} primaryLabel="Lectures" emptyMessage="No timetable slots scheduled yet." />
          </div>

          <div className="min-w-0 xl:col-span-4">
            <NeonDonutCard
              title="Assignment Mix"
              centerValue={ttStats.totalSlots}
              centerCaption="Total Slots"
              badgeText={`${ttStats.adjustedCount} Legacy Override${ttStats.adjustedCount === 1 ? '' : 's'}`}
              badgeAccent={ttStats.adjustedCount > 0 ? 'magenta' : 'cyan'}
              segments={[
                { label: 'Regular Assigned', value: ttStats.regularCount, accent: 'cyan' },
                { label: 'Legacy Pre-042 Override', value: ttStats.adjustedCount, accent: 'magenta' },
              ]}
            />
          </div>

          <div className="min-w-0 md:col-span-2 xl:col-span-4 card-fintech space-y-4">
            <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Slots by Branch</h2>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">Top branches by scheduled lectures</p>
            </div>
            <NeonHorizontalBarList rows={ttStats.branchRows} emptyMessage="No branch timetable entries yet." />
          </div>
        </div>
      )}

      <div className="no-print grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((c) => (
          <ActionTile
            key={c.path}
            title={c.name}
            description={c.desc}
            to={c.path}
            icon={c.icon}
            accent={c.accent}
          />
        ))}
      </div>
    </div>
  );
};

export default TimetableCoordinatorDashboard;
