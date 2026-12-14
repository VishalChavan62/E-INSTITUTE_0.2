// src/components/hod/HodCharts.tsx
import React, { useId, useState } from 'react';
import { BarChart3, CheckCircle2, AlertTriangle, TrendingUp } from 'lucide-react';

export interface AttendanceTrendPoint {
  date: string;
  label: string;
  attendancePct: number;
  sessionsCount: number;
  presentCount: number;
  totalCount: number;
}

export interface SubjectMetricRow {
  subject: string;
  facultyLabel: string;
  lecturesCount: number;
  practicalsCount: number;
  attendancePct: number | null;
  recordsCount: number;
}

function buildSmoothWavePath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx1 = p0.x + (p1.x - p0.x) * 0.45;
    const cx2 = p1.x - (p1.x - p0.x) * 0.45;
    d += ` C ${cx1.toFixed(1)} ${p0.y.toFixed(1)}, ${cx2.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

export const AttendanceTrendChart: React.FC<{
  points: AttendanceTrendPoint[];
  thresholdPct?: number;
}> = ({ points, thresholdPct = 75 }) => {
  const uid = useId().replace(/:/g, '');
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  if (points.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#CBD8F0] bg-[#F2F6FC] py-10 px-4 text-center dark:border-[#3B82F6]/25 dark:bg-[#080D24]">
        <TrendingUp className="h-7 w-7 text-[#2563EB] dark:text-[#00E5FF] mb-2" strokeWidth={1.75} />
        <p className="text-sm font-semibold text-[#0B132B] dark:text-[#F4F7FF]">
          No lecture attendance records for this view
        </p>
        <p className="mt-1 max-w-sm text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
          Attendance trends populate automatically once faculty submit theory attendance sessions.
        </p>
      </div>
    );
  }

  const width = 640;
  const height = 220;
  const padLeft = 40;
  const padRight = 18;
  const padTop = 20;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const coords = points.map((pt, i) => {
    const x =
      points.length === 1
        ? padLeft + plotW / 2
        : padLeft + (i / (points.length - 1)) * plotW;
    const clampedPct = Math.max(0, Math.min(100, pt.attendancePct));
    const y = padTop + plotH - (clampedPct / 100) * plotH;
    return { x, y, pt };
  });

  const linePath = buildSmoothWavePath(coords);
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : '';

  const selected = activeIndex !== null && coords[activeIndex] ? coords[activeIndex] : coords[coords.length - 1];
  const thresholdY = padTop + plotH - (Math.max(0, Math.min(100, thresholdPct)) / 100) * plotH;

  return (
    <div className="space-y-3">
      {/* Live Readout Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] px-3.5 py-2 text-xs dark:border-[#3B82F6]/20 dark:bg-[#111B40]/85">
        <div className="flex items-center gap-2 font-semibold text-[#0B132B] dark:text-[#F4F7FF]">
          <span
            className="h-2.5 w-2.5 rounded-full bg-[#2563EB] dark:bg-[#00E5FF]"
            style={{ boxShadow: '0 0 8px rgba(0, 229, 255, 0.7)' }}
          />
          <span>{selected.pt.label}</span>
          <span className="text-[#5F6F94] dark:text-[#8294BC] font-normal">({selected.pt.date})</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 tabular-nums">
          <span className="font-bold text-[#2563EB] dark:text-[#00E5FF]">
            {selected.pt.attendancePct}% Attendance
          </span>
          <span className="text-[#3E4C6E] dark:text-[#B8C7E8]">
            {selected.pt.sessionsCount} session{selected.pt.sessionsCount === 1 ? '' : 's'}
          </span>
          <span className="text-[#3E4C6E] dark:text-[#B8C7E8]">
            {selected.pt.presentCount}/{selected.pt.totalCount} present
          </span>
        </div>
      </div>

      {/* Responsive Neon Wave Area SVG Chart */}
      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`Attendance percentage trend across ${points.length} active lecture dates`}
          className="h-52 w-full select-none"
        >
          <defs>
            <linearGradient id={`wave-fill-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#00E5FF" stopOpacity="0.34" />
              <stop offset="55%" stopColor="#2979FF" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id={`wave-stroke-${uid}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#2979FF" />
              <stop offset="50%" stopColor="#00E5FF" />
              <stop offset="100%" stopColor="#FF2E93" />
            </linearGradient>
          </defs>

          {[0, 25, 50, 75, 100].map((val) => {
            const y = padTop + plotH - (val / 100) * plotH;
            const isTarget = val === 75 && thresholdPct === 75;
            return (
              <g key={val}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke={isTarget ? '#FF2E93' : 'currentColor'}
                  strokeOpacity={isTarget ? 0.5 : 0.12}
                  strokeDasharray={isTarget ? '4 4' : '2 4'}
                  strokeWidth={1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className={`text-[11px] font-medium ${
                    isTarget ? 'fill-pink-600 dark:fill-[#FF70B8]' : 'fill-[#5F6F94] dark:fill-[#8294BC]'
                  }`}
                >
                  {val}%
                </text>
              </g>
            );
          })}

          {thresholdPct !== 75 && (
            <line
              x1={padLeft}
              y1={thresholdY}
              x2={width - padRight}
              y2={thresholdY}
              stroke="#FF2E93"
              strokeOpacity={0.55}
              strokeDasharray="4 4"
              strokeWidth={1}
            />
          )}

          <text
            x={width - padRight}
            y={thresholdY - 5}
            textAnchor="end"
            className="fill-pink-600 dark:fill-[#FF70B8] text-[11px] font-semibold"
          >
            {thresholdPct}% Target
          </text>

          {coords.length > 1 ? (
            <>
              <path d={areaPath} fill={`url(#wave-fill-${uid})`} />
              <path
                d={linePath}
                fill="none"
                stroke={`url(#wave-stroke-${uid})`}
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <rect
              x={coords[0].x - 16}
              y={coords[0].y}
              width="32"
              height={Math.max(6, padTop + plotH - coords[0].y)}
              rx="8"
              fill={`url(#wave-fill-${uid})`}
              stroke="#00E5FF"
              strokeWidth="1.75"
            />
          )}

          {coords.map((c, idx) => {
            const isSelected = selected.pt.date === c.pt.date;
            const isLow = c.pt.attendancePct < thresholdPct;
            const showLabel =
              coords.length <= 8 ||
              idx === 0 ||
              idx === coords.length - 1 ||
              idx % Math.ceil(coords.length / 6) === 0;
            return (
              <g
                key={c.pt.date}
                tabIndex={0}
                role="button"
                aria-label={`${c.pt.label}: ${c.pt.attendancePct}% attendance across ${c.pt.sessionsCount} sessions`}
                aria-pressed={isSelected}
                onMouseEnter={() => setActiveIndex(idx)}
                onFocus={() => setActiveIndex(idx)}
                onClick={() => setActiveIndex(idx)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveIndex(idx);
                  } else if (e.key === 'ArrowRight' && idx + 1 < coords.length) {
                    e.preventDefault();
                    setActiveIndex(idx + 1);
                  } else if (e.key === 'ArrowLeft' && idx - 1 >= 0) {
                    e.preventDefault();
                    setActiveIndex(idx - 1);
                  }
                }}
                className="cursor-pointer focus:outline-none"
              >
                <circle cx={c.x} cy={c.y} r={14} fill="transparent" />
                {isSelected && (
                  <circle
                    cx={c.x}
                    cy={c.y}
                    r={10}
                    fill="none"
                    stroke={isLow ? '#FF2E93' : '#00E5FF'}
                    strokeOpacity={0.45}
                    strokeWidth="2"
                  />
                )}
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isSelected ? 5.5 : 4}
                  fill={isLow ? '#FF2E93' : '#00E5FF'}
                  className="stroke-white dark:stroke-[#0B122C]"
                  strokeWidth="2"
                />
                {showLabel && (
                  <text
                    x={c.x}
                    y={height - 10}
                    textAnchor="middle"
                    className="fill-[#3E4C6E] dark:fill-[#B8C7E8] text-[11px] font-medium"
                  >
                    {c.pt.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export const SubjectPerformanceList: React.FC<{
  subjects: SubjectMetricRow[];
  thresholdPct?: number;
}> = ({ subjects, thresholdPct = 75 }) => {
  if (subjects.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#CBD8F0] bg-[#F2F6FC] py-8 px-4 text-center dark:border-[#3B82F6]/25 dark:bg-[#080D24]">
        <BarChart3 className="h-6 w-6 text-[#2563EB] dark:text-[#00E5FF] mb-2" strokeWidth={1.75} />
        <p className="text-sm font-semibold text-[#0B132B] dark:text-[#F4F7FF]">
          No subject statistics available
        </p>
        <p className="mt-1 text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
          Allocate subjects and conduct lectures or practicals to track per-subject metrics.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {subjects.slice(0, 8).map((s) => {
        const pct = s.attendancePct;
        const isLow = pct !== null && pct < thresholdPct;
        return (
          <div
            key={s.subject}
            className="rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] p-3 dark:border-[#3B82F6]/20 dark:bg-[#111B40]/85"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-sm text-[#0B132B] dark:text-[#F4F7FF] truncate">
                  {s.subject}
                </div>
                <div className="text-xs text-[#3E4C6E] dark:text-[#B8C7E8] truncate">
                  {s.facultyLabel} · {s.lecturesCount} lecture{s.lecturesCount === 1 ? '' : 's'} · {s.practicalsCount} practical{s.practicalsCount === 1 ? '' : 's'}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {pct !== null ? (
                  <span className={isLow ? 'badge-magenta tabular-nums' : 'badge-cyan tabular-nums'}>
                    {isLow ? (
                      <AlertTriangle className="h-3 w-3" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    {pct}%
                  </span>
                ) : (
                  <span className="badge-blue">No records</span>
                )}
              </div>
            </div>
            {pct !== null && (
              <div
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`${s.subject} attendance percentage`}
                className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[#DCE6F7] dark:bg-[#080D24]"
              >
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    isLow
                      ? 'bg-gradient-to-r from-[#FF2E93] to-[#8B5CF6]'
                      : 'bg-gradient-to-r from-[#2979FF] to-[#00E5FF]'
                  }`}
                  style={{ width: `${Math.max(4, Math.min(100, pct))}%` }}
                />
              </div>
            )}
          </div>
        );
      })}
      {subjects.length > 8 && (
        <p className="text-xs text-[#5F6F94] dark:text-[#8294BC] text-right">
          Showing top 8 of {subjects.length} subjects
        </p>
      )}
    </div>
  );
};
