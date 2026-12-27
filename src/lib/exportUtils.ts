// src/lib/exportUtils.ts
import type * as XlsxType from 'xlsx';
import { REPORT_TEMPLATE_CONFIG } from './reportFormatters';
import { sanitizeSpreadsheetCell } from './security';

export interface TabularExportOptions {
  instituteName?: string;
  title: string;
  filtersSummary?: string;
  columns: string[];
  rows: (string | number)[][];
  filename?: string;
  sheetName?: string;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Defer revocation so mobile Safari / slow browsers finish reading the blob before release.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildWorksheet(XLSX: typeof XlsxType, options: TabularExportOptions): XlsxType.WorkSheet {
  const {
    instituteName = REPORT_TEMPLATE_CONFIG.institute.name,
    title,
    filtersSummary,
    columns,
    rows,
  } = options;

  const headerBlock: (string | number)[][] = [
    [instituteName],
    [title],
    [filtersSummary ? `Filters: ${filtersSummary}` : 'Filters: All Records', `Generated: ${new Date().toLocaleString()}`],
    [],
    columns,
    ...rows.map((r) => r.map((cell) => sanitizeSpreadsheetCell(cell ?? '') as string | number)),
  ];

  const ws = XLSX.utils.aoa_to_sheet(headerBlock);
  ws['!cols'] = columns.map((col, idx) => {
    const maxCell = rows.reduce((max, r) => Math.max(max, String(r[idx] ?? '').length), col.length);
    return { wch: Math.min(Math.max(maxCell + 4, 12), 42) };
  });
  return ws;
}

function sanitizeExportBasename(raw: string): string {
  return raw.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'report';
}

/**
 * Dynamically loads xlsx only when the user exports an Excel workbook.
 */
export async function downloadTableExcel(options: TabularExportOptions): Promise<void> {
  const XLSX = await import('xlsx');
  const ws = buildWorksheet(XLSX, options);
  const wb = XLSX.utils.book_new();
  const safeSheet = (options.sheetName || 'Report').slice(0, 31);
  XLSX.utils.book_append_sheet(wb, ws, safeSheet);
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const safeName = sanitizeExportBasename(options.filename || options.title);
  triggerDownload(
    new Blob([out], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    `${safeName}.xlsx`
  );
}

export function downloadTableCsv(options: TabularExportOptions) {
  const sanitizedRows = options.rows.map((r) =>
    r.map((cell) => sanitizeSpreadsheetCell(cell ?? '') as string | number)
  );
  const csv = [options.columns, ...sanitizedRows]
    .map((row) => row.map(escapeCsvCell).join(','))
    .join('\r\n');
  const safeName = sanitizeExportBasename(options.filename || options.title);
  triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `${safeName}.csv`);
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  triggerDownload(blob, filename);
}
