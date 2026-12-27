// src/components/ui/NeonCharts.tsx
import React, { useId, useState } from 'react';

export type NeonAccent = 'blue' | 'cyan' | 'magenta' | 'purple' | 'emerald' | 'amber';

const ACCENT_HEX: Record<NeonAccent, { stroke: string; glow: string; badge: string }> = {
  blue: { stroke: '#2979FF', glow: 'rgba(41, 121, 255, 0.55)', badge: 'badge-blue' },
  cyan: { stroke: '#00E5FF', glow: 'rgba(0, 229, 255, 0.55)', badge: 'badge-cyan' },
  magenta: { stroke: '#FF2E93', glow: 'rgba(255, 46, 147, 0.55)', badge: 'badge-magenta' },
  purple: { stroke: '#8B5CF6', glow: 'rgba(139, 92, 246, 0.55)', badge: 'badge-amethyst' },
  emerald: { stroke: '#10B981', glow: 'rgba(16, 185, 129, 0.5)', badge: 'badge-green' },
  amber: { stroke: '#F59E0B', glow: 'rgba(245, 158, 11, 0.5)', badge: 'badge-amber' },
};

/**
 * Segmented dotted radial neon circular gauge (Reference Image 1 aesthetic).
 * Displays genuine percentage metrics with crisp tabular readability and ARIA semantics.
 */
export const SegmentedNeonRing: React.FC<{
  percentage: number | null;
  label: string;
  sublabel?: string;
  accent?: NeonAccent;
  size?: number;
}> = ({ percentage, label, sublabel, accent = 'cyan', size = 132 }) => {
  const palette = ACCENT_HEX[accent];
  const clamped = percentage === null ? 0 : Math.max(0, Math.min(100, percentage));
  const totalDots = 24;
  const activeDots = percentage === null ? 0 : Math.round((clamped / 100) * totalDots);
  const cx = 64;
  const cy = 64;
  const radius = 50;

  return (
    <div className="flex flex-col items-center text-center">
      <div className="relative" style={{ width: size, height: size }}>
        <svg
          viewBox="0 0 128 128"
          role="img"
          aria-label={`${label}: ${percentage !== null ? `${clamped.toFixed(1)}%` : 'No data'}`}
          className="h-full w-full"
        >
          {Array.from({ length: totalDots }).map((_, i) => {
            const angle = ((i / totalDots) * 360 - 90) * (Math.PI / 180);
            const x = cx + radius * Math.cos(angle);
            const y = cy + radius * Math.sin(angle);
            const lit = i < activeDots;
            return (
              <circle
                key={i}
                cx={x.toFixed(1)}
                cy={y.toFixed(1)}
                r={lit ? 3.8 : 3.1}
                fill={lit ? palette.stroke : 'currentColor'}
                className={lit ? 'transition-all duration-300' : 'text-[#CBD8F0] dark:text-[#1E2B58]'}
                style={lit ? { filter: `drop-shadow(0 0 5px ${palette.glow})` } : undefined}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <span className="text-xl sm:text-2xl font-extrabold tabular-nums tracking-tight text-[#0B132B] dark:text-[#F4F7FF]">
            {percentage !== null ? `${Math.round(clamped)}%` : '—'}
          </span>
        </div>
      </div>
      <div className="mt-2 text-xs font-bold uppercase tracking-wider text-[#3E4C6E] dark:text-[#93C5FD]">
        {label}
      </div>
      {sublabel && (
        <div className="mt-0.5 text-xs text-[#5F6F94] dark:text-[#B8C7E8]">{sublabel}</div>
      )}
    </div>
  );
};

export interface DonutSegment {
  label: string;
  value: number;
  accent: NeonAccent;
}

/**
 * Balanced circular progress donut card (Reference Image 2 bottom row + Reference Image 1 glow).
 */
export const NeonDonutCard: React.FC<{
  title: string;
  centerValue: string | number;
  centerCaption?: string;
  badgeText?: string;
  badgeAccent?: NeonAccent;
  segments: DonutSegment[];
}> = ({
  title,
  centerValue,
  centerCaption,
  badgeText,
  badgeAccent = 'cyan',
  segments,
}) => {
  const glowId = useId().replace(/:/g, '');
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const total = segments.reduce((acc, s) => acc + Math.max(0, s.value), 0);

  let cumulative = 0;
  const arcs = segments.map((seg) => {
    const val = Math.max(0, seg.value);
    const frac = total > 0 ? val / total : 0;
    const len = frac * circumference;
    const offset = -cumulative;
    cumulative += len;
    return {
      ...seg,
      len,
      offset,
      pct: total > 0 ? Math.round((val / total) * 100) : 0,
    };
  });

  return (
    <div className="card-fintech flex flex-col justify-between space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#3E4C6E] dark:text-[#93C5FD] truncate">
          {title}
        </h3>
        {badgeText && <span className={ACCENT_HEX[badgeAccent].badge}>{badgeText}</span>}
      </div>

      <div className="flex items-center justify-center py-1">
        <div className="relative h-32 w-32 shrink-0">
          <svg
            viewBox="0 0 112 112"
            role="img"
            aria-label={`${title}: ${centerValue}${segments.map((s) => `, ${s.label} ${s.value}`).join('')}`}
            className="h-full w-full -rotate-90"
          >
            <defs>
              <filter id={`donut-glow-${glowId}`} x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="2.2" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>
            <circle
              cx="56"
              cy="56"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="11"
              className="text-[#E2EAF7] dark:text-[#162250]"
            />
            {total > 0 &&
              arcs.map((a) =>
                a.len > 0.4 ? (
                  <circle
                    key={a.label}
                    cx="56"
                    cy="56"
                    r={radius}
                    fill="none"
                    stroke={ACCENT_HEX[a.accent].stroke}
                    strokeWidth="11"
                    strokeLinecap={arcs.filter((x) => x.len > 0).length === 1 ? 'butt' : 'round'}
                    strokeDasharray={`${Math.max(0, a.len - 2).toFixed(2)} ${circumference.toFixed(2)}`}
                    strokeDashoffset={a.offset.toFixed(2)}
                    filter={`url(#donut-glow-${glowId})`}
                  />
                ) : null
              )}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-2">
            <span className="text-xl font-extrabold tabular-nums tracking-tight text-[#0B132B] dark:text-[#F4F7FF]">
              {centerValue}
            </span>
            {centerCaption && (
              <span className="text-[11px] font-semibold text-[#5F6F94] dark:text-[#B8C7E8] leading-tight">
                {centerCaption}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-[#E5ECF8] pt-3 dark:border-[#3B82F6]/15">
        {arcs.map((a) => (
          <div key={a.label} className="flex min-w-0 items-center justify-between gap-1.5 text-xs">
            <span className="flex items-center gap-1.5 min-w-0 text-[#3E4C6E] dark:text-[#B8C7E8]">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: ACCENT_HEX[a.accent].stroke }}
                aria-hidden="true"
              />
              <span className="truncate">{a.label}</span>
            </span>
            <span className="font-bold tabular-nums text-[#0B132B] dark:text-[#F4F7FF]">
              {a.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export interface BarDatum {
  label: string;
  shortLabel?: string;
  value: number;
  secondaryValue?: number;
  secondaryLabel?: string;
  hint?: string;
}

/**
 * Glowing vertical gradient bar graph with peak accents and keyboard-accessible tooltips
 * (Reference Image 1 top-center / bottom-center neon bars).
 */
export const NeonVerticalBarChart: React.FC<{
  data: BarDatum[];
  primaryLabel?: string;
  emptyMessage?: string;
  accent?: NeonAccent;
  highlightMaxMagenta?: boolean;
}> = ({
  data,
  primaryLabel = 'Count',
  emptyMessage = 'No records available to chart.',
  accent = 'blue',
  highlightMaxMagenta = true,
}) => {
  const gradId = useId().replace(/:/g, '');
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[#CBD8F0] bg-[#F2F6FC] py-8 px-4 text-center text-xs text-[#5F6F94] dark:border-[#3B82F6]/25 dark:bg-[#080D24] dark:text-[#B8C7E8]">
        {emptyMessage}
      </div>
    );
  }

  const maxVal = Math.max(1, ...data.map((d) => d.value));
  const selected = activeIdx !== null && data[activeIdx] ? data[activeIdx] : data[0];
  const width = 640;
  const height = 220;
  const padL = 38;
  const padR = 16;
  const padT = 20;
  const padB = 38;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const step = plotW / data.length;
  const barW = Math.min(34, Math.max(14, step * 0.56));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] px-3.5 py-2 text-xs dark:border-[#3B82F6]/20 dark:bg-[#111B40]/85">
        <div className="flex items-center gap-2 font-semibold text-[#0B132B] dark:text-[#F4F7FF] truncate">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: ACCENT_HEX[accent].stroke }}
          />
          <span className="truncate">{selected.label}</span>
          {selected.hint && (
            <span className="text-[#5F6F94] dark:text-[#B8C7E8] font-normal truncate">
              · {selected.hint}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 tabular-nums font-bold">
          <span className="text-[#2563EB] dark:text-[#00E5FF]">
            {selected.value} {primaryLabel}
          </span>
          {selected.secondaryValue !== undefined && (
            <span className="text-[#DB2777] dark:text-[#FF70B8]">
              {selected.secondaryValue} {selected.secondaryLabel || 'Secondary'}
            </span>
          )}
        </div>
      </div>

      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${primaryLabel} bar chart across ${data.length} items`}
          className="h-52 w-full select-none"
        >
          <defs>
            <linearGradient id={`bar-blue-${gradId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#00E5FF" />
              <stop offset="100%" stopColor="#2979FF" stopOpacity="0.72" />
            </linearGradient>
            <linearGradient id={`bar-mag-${gradId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FF2E93" />
              <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0.75" />
            </linearGradient>
          </defs>

          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = padT + plotH * (1 - t);
            const tickVal = Math.round(maxVal * t);
            return (
              <g key={t}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="currentColor"
                  strokeOpacity="0.12"
                  strokeDasharray="3 4"
                />
                <text
                  x={padL - 7}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-[#5F6F94] dark:fill-[#8294BC] text-[11px] font-medium"
                >
                  {tickVal}
                </text>
              </g>
            );
          })}

          {data.map((d, idx) => {
            const frac = d.value / maxVal;
            const bh = d.value > 0 ? Math.max(6, frac * plotH) : 2;
            const x = padL + idx * step + (step - barW) / 2;
            const y = padT + plotH - bh;
            const isPeak = highlightMaxMagenta && d.value === maxVal && d.value > 0;
            const isSelected = selected.label === d.label;
            const xLabel = (d.shortLabel || d.label).slice(0, data.length > 8 ? 6 : 10);

            return (
              <g
                key={d.label}
                tabIndex={0}
                role="button"
                aria-label={`${d.label}: ${d.value} ${primaryLabel}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onFocus={() => setActiveIdx(idx)}
                onClick={() => setActiveIdx(idx)}
                className="cursor-pointer focus:outline-none"
              >
                <rect
                  x={padL + idx * step}
                  y={padT}
                  width={step}
                  height={plotH + padB}
                  fill="transparent"
                />
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={bh}
                  rx={Math.min(8, barW / 2)}
                  fill={isPeak ? `url(#bar-mag-${gradId})` : `url(#bar-blue-${gradId})`}
                  opacity={activeIdx === null || isSelected ? 1 : 0.65}
                />
                {d.value > 0 && (
                  <text
                    x={x + barW / 2}
                    y={Math.max(12, y - 5)}
                    textAnchor="middle"
                    className="fill-[#0B132B] dark:fill-[#F4F7FF] text-[10.5px] font-bold tabular-nums"
                  >
                    {d.value}
                  </text>
                )}
                <text
                  x={x + barW / 2}
                  y={height - 12}
                  textAnchor="middle"
                  className="fill-[#3E4C6E] dark:fill-[#B8C7E8] text-[10.5px] font-medium"
                >
                  {xLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export interface HorizontalBarRow {
  id: string;
  label: string;
  value: number;
  maxValue?: number;
  rightText: string;
  sublabel?: string;
  accent?: NeonAccent;
}

/**
 * Horizontal glowing bar list (Reference Image 2 middle-right + bottom bars).
 */
export const NeonHorizontalBarList: React.FC<{
  rows: HorizontalBarRow[];
  emptyMessage?: string;
}> = ({ rows, emptyMessage = 'No records available.' }) => {
  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[#CBD8F0] bg-[#F2F6FC] py-8 px-4 text-center text-xs text-[#5F6F94] dark:border-[#3B82F6]/25 dark:bg-[#080D24] dark:text-[#B8C7E8]">
        {emptyMessage}
      </div>
    );
  }

  const globalMax = Math.max(1, ...rows.map((r) => r.maxValue ?? r.value));

  return (
    <div className="space-y-3">
      {rows.map((row, idx) => {
        const denom = row.maxValue ?? globalMax;
        const pct = denom > 0 ? Math.min(100, Math.max(row.value > 0 ? 4 : 0, (row.value / denom) * 100)) : 0;
        const accent: NeonAccent = row.accent ?? (idx % 3 === 0 ? 'cyan' : idx % 3 === 1 ? 'blue' : 'magenta');
        const fillColor = ACCENT_HEX[accent].stroke;

        return (
          <div key={row.id} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <span className="font-semibold text-[#0B132B] dark:text-[#F4F7FF] truncate block">
                  {row.label}
                </span>
                {row.sublabel && (
                  <span className="text-[11px] text-[#5F6F94] dark:text-[#B8C7E8] truncate block">
                    {row.sublabel}
                  </span>
                )}
              </div>
              <span className="shrink-0 font-bold tabular-nums text-[#0B132B] dark:text-[#00E5FF]">
                {row.rightText}
              </span>
            </div>
            <div
              role="progressbar"
              aria-valuenow={Math.round(pct)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`${row.label}: ${row.rightText}`}
              className="h-2.5 w-full overflow-hidden rounded-full bg-[#E2EAF7] dark:bg-[#111B40]"
            >
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${pct}%`,
                  backgroundColor: fillColor,
                  boxShadow: pct > 0 ? `0 0 10px ${ACCENT_HEX[accent].glow}` : undefined,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

export interface WavePoint {
  label: string;
  value: number;
  hint?: string;
}

/**
 * Smooth glowing wave area chart (Reference Image 1 bottom-right card).
 */
export const NeonWaveAreaChart: React.FC<{
  points: WavePoint[];
  unitLabel?: string;
  emptyMessage?: string;
}> = ({ points, unitLabel = '', emptyMessage = 'No trend records available.' }) => {
  const waveId = useId().replace(/:/g, '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (points.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[#CBD8F0] bg-[#F2F6FC] py-8 px-4 text-center text-xs text-[#5F6F94] dark:border-[#3B82F6]/25 dark:bg-[#080D24] dark:text-[#B8C7E8]">
        {emptyMessage}
      </div>
    );
  }

  const width = 620;
  const height = 190;
  const padL = 36;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const maxV = Math.max(1, ...points.map((p) => p.value));

  const coords = points.map((p, idx) => {
    const x = points.length === 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW;
    const y = padT + plotH - (Math.max(0, p.value) / maxV) * plotH;
    return { x, y, p };
  });

  let linePath = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const cx1 = p0.x + (p1.x - p0.x) * 0.45;
    const cx2 = p1.x - (p1.x - p0.x) * 0.45;
    linePath += ` C ${cx1.toFixed(1)} ${p0.y.toFixed(1)}, ${cx2.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

  const active = hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx] : coords[coords.length - 1];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] px-3.5 py-2 text-xs dark:border-[#3B82F6]/20 dark:bg-[#111B40]/85">
        <span className="font-semibold text-[#0B132B] dark:text-[#F4F7FF] truncate">
          {active.p.label}
          {active.p.hint ? ` · ${active.p.hint}` : ''}
        </span>
        <span className="font-bold tabular-nums text-[#2563EB] dark:text-[#00E5FF]">
          {active.p.value}
          {unitLabel ? ` ${unitLabel}` : ''}
        </span>
      </div>
      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`Trend chart across ${points.length} data points`}
          className="h-44 w-full select-none"
        >
          <defs>
            <linearGradient id={`nw-fill-${waveId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2979FF" stopOpacity="0.42" />
              <stop offset="65%" stopColor="#8B5CF6" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#060A1B" stopOpacity="0.0" />
            </linearGradient>
            <linearGradient id={`nw-line-${waveId}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#00E5FF" />
              <stop offset="50%" stopColor="#2979FF" />
              <stop offset="100%" stopColor="#FF2E93" />
            </linearGradient>
          </defs>
          {[0, 0.5, 1].map((t) => {
            const y = padT + plotH * (1 - t);
            return (
              <g key={t}>
                <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="currentColor" strokeOpacity="0.12" strokeDasharray="3 4" />
                <text x={padL - 7} y={y + 3.5} textAnchor="end" className="fill-[#5F6F94] dark:fill-[#8294BC] text-[11px]">
                  {Math.round(maxV * t)}
                </text>
              </g>
            );
          })}
          {coords.length > 1 ? (
            <>
              <path d={areaPath} fill={`url(#nw-fill-${waveId})`} />
              <path d={linePath} fill="none" stroke={`url(#nw-line-${waveId})`} strokeWidth="2.8" strokeLinecap="round" />
            </>
          ) : (
            <rect
              x={coords[0].x - 14}
              y={coords[0].y}
              width="28"
              height={Math.max(4, padT + plotH - coords[0].y)}
              rx="6"
              fill={`url(#nw-fill-${waveId})`}
              stroke="#00E5FF"
              strokeWidth="1.5"
            />
          )}
          {coords.map((c, idx) => (
            <g
              key={`${c.p.label}-${idx}`}
              tabIndex={0}
              role="button"
              aria-label={`${c.p.label}: ${c.p.value} ${unitLabel}`}
              onMouseEnter={() => setHoverIdx(idx)}
              onFocus={() => setHoverIdx(idx)}
              onClick={() => setHoverIdx(idx)}
              className="cursor-pointer focus:outline-none"
            >
              <circle cx={c.x} cy={c.y} r={12} fill="transparent" />
              <circle
                cx={c.x}
                cy={c.y}
                r={active.p.label === c.p.label ? 5 : 3.5}
                fill="#00E5FF"
                className="stroke-white dark:stroke-[#0B122C]"
                strokeWidth="2"
              />
              <text
                x={c.x}
                y={height - 10}
                textAnchor="middle"
                className="fill-[#3E4C6E] dark:fill-[#B8C7E8] text-[10.5px] font-medium"
              >
                {c.p.label.slice(0, 8)}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
};
