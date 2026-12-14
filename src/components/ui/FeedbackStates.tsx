// src/components/ui/FeedbackStates.tsx
import React from 'react';
import { Inbox, type LucideIcon } from 'lucide-react';

export const LoadingSkeleton: React.FC<{
  rows?: number;
  cardGrid?: boolean;
  columns?: number;
}> = ({ rows = 3, cardGrid = false, columns = 3 }) => {
  if (cardGrid) {
    const colClass =
      columns === 4
        ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
        : columns === 2
        ? 'grid-cols-1 sm:grid-cols-2'
        : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';

    return (
      <div
        className={`grid gap-4 ${colClass}`}
        aria-busy="true"
        aria-label="Loading content"
      >
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="card-fintech h-28 animate-pulse bg-[#E9EFFB] dark:bg-[#0D1636]"
          />
        ))}
      </div>
    );
  }

  return (
    <div
      className="card-fintech space-y-3 animate-pulse"
      aria-busy="true"
      aria-label="Loading records"
    >
      <div className="h-4 w-1/3 rounded-full bg-[#D4E0F4] dark:bg-[#1E2B58]" />
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-10 w-full rounded-lg bg-[#E9EFFB] dark:bg-[#111B40]"
        />
      ))}
    </div>
  );
};

interface EmptyStateProps {
  title?: string;
  message: string;
  action?: React.ReactNode;
  icon?: LucideIcon;
  compact?: boolean;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  title = 'No records available',
  message,
  action,
  icon: Icon = Inbox,
  compact = false,
}) => (
  <div
    className={`card-fintech flex flex-col items-center justify-center text-center ${
      compact ? 'py-7 px-4' : 'py-10 px-6'
    }`}
  >
    <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-[#93C5FD] bg-[#EFF6FF] text-[#2563EB] dark:border-[#3B82F6]/35 dark:bg-[#2979FF]/15 dark:text-[#00E5FF]">
      <Icon className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
    </div>
    <h3 className="text-sm font-semibold text-[#0B132B] dark:text-[#F4F7FF]">{title}</h3>
    <p className="mt-1 max-w-md text-xs leading-relaxed text-[#3E4C6E] dark:text-[#B8C7E8]">
      {message}
    </p>
    {action && <div className="mt-4">{action}</div>}
  </div>
);
