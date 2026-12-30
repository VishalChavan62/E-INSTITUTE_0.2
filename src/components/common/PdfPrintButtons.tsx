// src/components/common/PdfPrintButtons.tsx
import React, { useState } from 'react';
import { FileDown, FileText, Printer } from 'lucide-react';
import type { AcademicLevel } from '../../lib/adminHelpers';
import type { PdfReportOptions, ReportBranchRef } from '../../lib/reportFormatters';
import { sanitizeErrorMessage } from '../../lib/security';

interface PdfPrintButtonsProps {
  title: string;
  subtitle?: string;
  columns: string[];
  rows: (string | number)[][];
  filename?: string;
  instituteName?: string;
  academicLevel?: AcademicLevel | 'ALL' | string | null;
  department?: string | null;
  branchName?: string | null;
  branchId?: string | null;
  branches?: ReportBranchRef[];
  academicYear?: string | null;
  semester?: string | number | null;
  reportClassName?: string | null;
  periodLabel?: string | null;
  dateLabel?: string | null;
  summaryParagraph?: string | null;
  orientation?: 'portrait' | 'landscape' | 'auto';
  className?: string;
  showDocButton?: boolean;
  showPrintButton?: boolean;
  disabled?: boolean;
}

const PdfPrintButtons: React.FC<PdfPrintButtonsProps> = ({
  title,
  subtitle,
  columns,
  rows,
  filename,
  instituteName,
  academicLevel,
  department,
  branchName,
  branchId,
  branches,
  academicYear,
  semester,
  reportClassName,
  periodLabel,
  dateLabel,
  summaryParagraph,
  orientation = 'auto',
  className = '',
  showDocButton = true,
  showPrintButton = true,
  disabled = false,
}) => {
  const [busyAction, setBusyAction] = useState<'pdf' | 'doc' | 'print' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const reportOptions: PdfReportOptions = {
    title,
    subtitle,
    columns,
    rows,
    filename,
    instituteName,
    academicLevel,
    department,
    branchName,
    branchId,
    branches,
    academicYear,
    semester,
    className: reportClassName,
    periodLabel,
    dateLabel,
    summaryParagraph,
    orientation,
  };

  return (
    <div className={`no-print flex flex-col gap-1.5 ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={disabled || busyAction !== null}
          onClick={() => {
            setActionError(null);
            setBusyAction('pdf');
            void import('../../lib/pdfExport')
              .then(({ downloadTablePdf }) => downloadTablePdf(reportOptions))
              .catch((err) => setActionError(sanitizeErrorMessage(err, 'Failed to generate PDF report.')))
              .finally(() => setBusyAction(null));
          }}
          className="btn-outline-fintech px-3 py-1.5 text-xs"
        >
          <FileDown className="h-3.5 w-3.5 text-violet-500" />
          {busyAction === 'pdf' ? 'Generating PDF...' : 'Download PDF'}
        </button>
        {showDocButton && (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => {
              setActionError(null);
              setBusyAction('doc');
              void import('../../lib/docPrintExport')
                .then(({ downloadTableDoc }) => downloadTableDoc(reportOptions))
                .catch((err) => setActionError(sanitizeErrorMessage(err, 'Failed to generate DOC report.')))
                .finally(() => setBusyAction(null));
            }}
            className="btn-outline-fintech px-3 py-1.5 text-xs"
          >
            <FileText className="h-3.5 w-3.5 text-blue-500" />
            {busyAction === 'doc' ? 'Generating DOC...' : 'Download DOC'}
          </button>
        )}
        {showPrintButton && (
          <button
            type="button"
            disabled={disabled || busyAction !== null}
            onClick={() => {
              setActionError(null);
              setBusyAction('print');
              void import('../../lib/docPrintExport')
                .then(({ printReport }) => printReport(reportOptions))
                .catch((err) => setActionError(sanitizeErrorMessage(err, 'Failed to open print preview.')))
                .finally(() => setBusyAction(null));
            }}
            className="btn-outline-fintech px-3 py-1.5 text-xs"
          >
            <Printer className="h-3.5 w-3.5 text-emerald-500" />
            {busyAction === 'print' ? 'Preparing...' : 'Print'}
          </button>
        )}
      </div>
      {actionError && (
        <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
          {actionError}
        </p>
      )}
    </div>
  );
};

export default PdfPrintButtons;
