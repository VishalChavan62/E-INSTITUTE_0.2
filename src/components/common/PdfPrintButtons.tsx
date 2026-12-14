// src/components/common/PdfPrintButtons.tsx
import React, { useState } from 'react';
import { FileDown, FileText, Printer } from 'lucide-react';
import type { AcademicLevel } from '../../lib/adminHelpers';
import type { PdfReportOptions, ReportBranchRef } from '../../lib/reportFormatters';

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
}) => {
  const [busyAction, setBusyAction] = useState<'pdf' | 'doc' | 'print' | null>(null);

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
    <div className={`no-print flex flex-wrap items-center gap-2 ${className}`}>
      <button
        type="button"
        disabled={busyAction !== null}
        onClick={() => {
          setBusyAction('pdf');
          void import('../../lib/pdfExport')
            .then(({ downloadTablePdf }) => downloadTablePdf(reportOptions))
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
            setBusyAction('doc');
            void import('../../lib/docPrintExport')
              .then(({ downloadTableDoc }) => downloadTableDoc(reportOptions))
              .finally(() => setBusyAction(null));
          }}
          className="btn-outline-fintech px-3 py-1.5 text-xs"
        >
          <FileText className="h-3.5 w-3.5 text-blue-500" />
          {busyAction === 'doc' ? 'Generating DOC...' : 'Download DOC'}
        </button>
      )}
      <button
        type="button"
        disabled={busyAction !== null}
        onClick={() => {
          setBusyAction('print');
          void import('../../lib/docPrintExport')
            .then(({ printReport }) => printReport(reportOptions))
            .finally(() => setBusyAction(null));
        }}
        className="btn-outline-fintech px-3 py-1.5 text-xs"
      >
        <Printer className="h-3.5 w-3.5 text-emerald-500" />
        Print
      </button>
    </div>
  );
};

export default PdfPrintButtons;
