// src/components/ui/DashboardCard.tsx
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, type LucideIcon } from 'lucide-react';

export type CardAccent =
  | 'amethyst'
  | 'blue'
  | 'cyan'
  | 'magenta'
  | 'purple'
  | 'emerald'
  | 'amber'
  | 'rose';

interface ActionTileProps {
  title: string;
  description: string;
  to: string;
  icon: LucideIcon;
  accent?: CardAccent;
}

const TILE_ICON_STYLES: Record<CardAccent, string> = {
  amethyst:
    'border-[#93C5FD] bg-[#EFF6FF] text-[#2563EB] group-hover:bg-[#2563EB] group-hover:text-white dark:border-[#3B82F6]/35 dark:bg-[#2979FF]/15 dark:text-[#60A5FA] dark:group-hover:bg-[#2979FF] dark:group-hover:text-white',
  blue:
    'border-[#93C5FD] bg-[#EFF6FF] text-[#2563EB] group-hover:bg-[#2563EB] group-hover:text-white dark:border-[#3B82F6]/35 dark:bg-[#2979FF]/15 dark:text-[#60A5FA] dark:group-hover:bg-[#2979FF] dark:group-hover:text-white',
  cyan:
    'border-cyan-300 bg-cyan-50 text-cyan-700 group-hover:bg-cyan-600 group-hover:text-white dark:border-[#00E5FF]/35 dark:bg-[#00E5FF]/15 dark:text-[#00E5FF] dark:group-hover:bg-[#00E5FF] dark:group-hover:text-[#060A1B]',
  magenta:
    'border-pink-300 bg-pink-50 text-pink-700 group-hover:bg-pink-600 group-hover:text-white dark:border-[#FF2E93]/35 dark:bg-[#FF2E93]/15 dark:text-[#FF70B8] dark:group-hover:bg-[#FF2E93] dark:group-hover:text-white',
  purple:
    'border-violet-300 bg-violet-50 text-violet-700 group-hover:bg-violet-600 group-hover:text-white dark:border-[#8B5CF6]/35 dark:bg-[#8B5CF6]/15 dark:text-[#C4B5FD] dark:group-hover:bg-[#8B5CF6] dark:group-hover:text-white',
  emerald:
    'border-emerald-200 bg-emerald-50 text-emerald-700 group-hover:bg-emerald-600 group-hover:text-white dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-300 dark:group-hover:bg-emerald-500 dark:group-hover:text-[#060A1B]',
  amber:
    'border-amber-200 bg-amber-50 text-amber-700 group-hover:bg-amber-600 group-hover:text-white dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-300 dark:group-hover:bg-amber-500 dark:group-hover:text-[#060A1B]',
  rose:
    'border-rose-200 bg-rose-50 text-rose-700 group-hover:bg-rose-600 group-hover:text-white dark:border-rose-500/35 dark:bg-rose-500/15 dark:text-rose-300 dark:group-hover:bg-rose-500 dark:group-hover:text-white',
};

export const ActionTile: React.FC<ActionTileProps> = ({
  title,
  description,
  to,
  icon: Icon,
  accent = 'blue',
}) => {
  return (
    <Link to={to} className="card-fintech-interactive group flex flex-col justify-between">
      <div className="flex items-start justify-between">
        <span
          className={`flex h-10 w-10 items-center justify-center rounded-xl border transition-all duration-150 ${TILE_ICON_STYLES[accent]}`}
        >
          <Icon className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <ArrowUpRight
          className="h-4 w-4 text-[#5F6F94] transition-colors duration-150 group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </div>
      <div className="mt-4">
        <div className="text-sm font-bold text-[#0B132B] transition-colors duration-150 group-hover:text-[#2563EB] dark:text-[#F4F7FF] dark:group-hover:text-[#00E5FF]">
          {title}
        </div>
        <div className="mt-1 text-xs leading-relaxed text-[#3E4C6E] dark:text-[#B8C7E8]">
          {description}
        </div>
      </div>
    </Link>
  );
};

interface StatCardProps {
  label: string;
  value: string | number;
  accent?: CardAccent;
  hint?: string;
  icon?: LucideIcon;
}

const STAT_STYLES: Record<CardAccent, { strip: string; value: string; icon: string }> = {
  amethyst: {
    strip: 'from-[#2979FF] to-[#00E5FF]',
    value: 'text-[#2563EB] dark:text-[#60A5FA]',
    icon: 'bg-[#EFF6FF] text-[#2563EB] border-[#93C5FD] dark:bg-[#2979FF]/15 dark:text-[#60A5FA] dark:border-[#3B82F6]/35',
  },
  blue: {
    strip: 'from-[#2979FF] to-[#6366F1]',
    value: 'text-[#2563EB] dark:text-[#60A5FA]',
    icon: 'bg-[#EFF6FF] text-[#2563EB] border-[#93C5FD] dark:bg-[#2979FF]/15 dark:text-[#60A5FA] dark:border-[#3B82F6]/35',
  },
  cyan: {
    strip: 'from-[#00E5FF] to-[#2979FF]',
    value: 'text-cyan-700 dark:text-[#00E5FF]',
    icon: 'bg-cyan-50 text-cyan-700 border-cyan-300 dark:bg-[#00E5FF]/15 dark:text-[#00E5FF] dark:border-[#00E5FF]/35',
  },
  magenta: {
    strip: 'from-[#FF2E93] to-[#8B5CF6]',
    value: 'text-pink-700 dark:text-[#FF70B8]',
    icon: 'bg-pink-50 text-pink-700 border-pink-300 dark:bg-[#FF2E93]/15 dark:text-[#FF70B8] dark:border-[#FF2E93]/35',
  },
  purple: {
    strip: 'from-[#8B5CF6] to-[#00E5FF]',
    value: 'text-violet-700 dark:text-[#C4B5FD]',
    icon: 'bg-violet-50 text-violet-700 border-violet-300 dark:bg-[#8B5CF6]/15 dark:text-[#C4B5FD] dark:border-[#8B5CF6]/35',
  },
  emerald: {
    strip: 'from-emerald-400 to-[#00E5FF]',
    value: 'text-emerald-700 dark:text-emerald-400',
    icon: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/35',
  },
  amber: {
    strip: 'from-amber-400 to-[#FF2E93]',
    value: 'text-amber-700 dark:text-amber-400',
    icon: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/35',
  },
  rose: {
    strip: 'from-rose-500 to-[#FF2E93]',
    value: 'text-rose-700 dark:text-rose-400',
    icon: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/35',
  },
};

export const StatCard: React.FC<StatCardProps> = ({
  label,
  value,
  accent = 'blue',
  hint,
  icon: Icon,
}) => {
  const style = STAT_STYLES[accent] ?? STAT_STYLES.blue;

  return (
    <div className="card-fintech relative overflow-hidden flex flex-col justify-between">
      <div
        aria-hidden="true"
        className={`absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r ${style.strip}`}
      />
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#3E4C6E] dark:text-[#B8C7E8]">
          {label}
        </div>
        {Icon && (
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${style.icon}`}>
            <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </span>
        )}
      </div>
      <div className="mt-2.5 flex items-baseline justify-between gap-2">
        <div className={`text-2xl sm:text-3xl font-extrabold tabular-nums tracking-tight ${style.value}`}>
          {value}
        </div>
        {hint && (
          <span className="text-[11px] font-medium text-[#5F6F94] dark:text-[#B8C7E8] truncate">
            {hint}
          </span>
        )}
      </div>
    </div>
  );
};
