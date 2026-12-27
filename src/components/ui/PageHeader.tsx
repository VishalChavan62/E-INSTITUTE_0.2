// src/components/ui/PageHeader.tsx
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  backTo?: string;
  backLabel?: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}

export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  subtitle,
  backTo,
  backLabel = 'Back to Dashboard',
  badge,
  actions,
}) => {
  return (
    <div className="flex flex-col gap-3 border-b border-[#D4E0F4]/90 pb-4 lg:flex-row lg:items-start lg:justify-between dark:border-[#3B82F6]/20">
      <div className="min-w-0 space-y-1">
        {badge && <div className="flex flex-wrap items-center gap-2 pb-0.5">{badge}</div>}
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle max-w-3xl">{subtitle}</p>}
      </div>
      {(actions || backTo) && (
        <div className="no-print flex flex-wrap items-center gap-2 min-w-0 max-w-full self-start lg:self-center">
          {actions}
          {backTo && (
            <Link to={backTo} className="btn-fintech-secondary text-xs sm:text-sm">
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              <span>{backLabel}</span>
            </Link>
          )}
        </div>
      )}
    </div>
  );
};

export default PageHeader;
