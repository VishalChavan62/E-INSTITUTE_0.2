// src/lib/reportGenerator.ts
import { triggerBlobDownload } from './exportUtils';
import {
  buildCustomReportDocumentHtml,
  buildHtmlDataTable,
  loadReportImages,
} from './reportFormatters';
import { escapeHtml, sanitizeReportHtmlTemplate, sanitizeSpreadsheetCell } from './security';

export interface ReportTemplateRecord {
  id: string;
  name: string;
  report_category: string;
  file_name: string;
  file_type: 'xlsx' | 'csv' | 'html' | 'json';
  template_schema: {
    type: 'tabular' | 'html' | 'json';
    titleRows?: string[][];
    columns?: string[];
    html?: string;
    fields?: string[];
  };
}

const normalizeKey = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, '');

const resolveFieldValue = (row: Record<string, any>, columnHeader: string): any => {
  const target = normalizeKey(columnHeader.replace(/[{}]/g, ''));
  for (const key of Object.keys(row)) {
    if (normalizeKey(key) === target) {
      return row[key] ?? '';
    }
  }
  return '';
};

export interface ReportTemplateContext {
  academicLevel?: 'DIPLOMA' | 'DEGREE' | 'ALL' | null;
  department?: string | null;
  academicYear?: string | null;
  semester?: string | number | null;
}

const escapeCsvField = (v: unknown): string => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const generateReportFromTemplate = async (
  template: ReportTemplateRecord,
  records: Record<string, any>[],
  context?: ReportTemplateContext
): Promise<void> => {
  const safeName =
    template.name.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'report';
  const schema = template.template_schema;

  if (schema.type === 'tabular') {
    const columns = schema.columns && schema.columns.length > 0
      ? schema.columns
      : Object.keys(records[0] ?? {});
    const titleRows = schema.titleRows ?? [];
    const dataRows = records.map((rec) =>
      columns.map((col) => sanitizeSpreadsheetCell(resolveFieldValue(rec, col)))
    );

    const aoa: any[][] = [...titleRows, columns, ...dataRows];

    if (template.file_type === 'csv') {
      const csv = aoa.map((row) => row.map(escapeCsvField).join(',')).join('\r\n');
      triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `${safeName}.csv`);
    } else {
      const XLSX = await import('xlsx');
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Report');
      const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      triggerBlobDownload(
        new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `${safeName}.xlsx`
      );
    }
    return;
  }

  if (schema.type === 'html') {
    const keys = records.length > 0 ? Object.keys(records[0]) : [];
    const tableHtml = buildHtmlDataTable({
      title: template.name,
      columns: keys,
      rows: records.map((r) => keys.map((k) => String(r[k] ?? ''))),
      academicLevel: context?.academicLevel ?? 'ALL',
      department: context?.department ?? null,
      academicYear: context?.academicYear ?? null,
      semester: context?.semester ?? null,
    });
    const rawTpl = schema.html ? sanitizeReportHtmlTemplate(schema.html) : '';
    const deptText = context?.department ? escapeHtml(context.department) : 'All Departments';
    const courseText = escapeHtml(context?.academicLevel ?? 'ALL');
    const yearText = context?.academicYear ? escapeHtml(context.academicYear) : 'All';
    const semText = context?.semester ? escapeHtml(String(context.semester)) : 'All';
    const innerHtml = rawTpl
      ? rawTpl
          .replace(/<!doctype[^>]*>/gi, '')
          .replace(/<\/?(?:html|head|body)[^>]*>/gi, '')
          .replace(/\{\{title\}\}/gi, escapeHtml(template.name))
          .replace(/\{\{generated_at\}\}/gi, escapeHtml(new Date().toLocaleString()))
          .replace(/\{\{department\}\}/gi, deptText)
          .replace(/\{\{course_type\}\}/gi, courseText)
          .replace(/\{\{academic_year\}\}/gi, yearText)
          .replace(/\{\{semester\}\}/gi, semText)
          .replace(/\{\{rows\}\}/gi, tableHtml)
      : tableHtml;

    const assets = await loadReportImages();
    const html = buildCustomReportDocumentHtml(
      {
        title: template.name,
        columns: keys,
        rows: records.map((r) => keys.map((k) => String(r[k] ?? ''))),
        academicLevel: context?.academicLevel ?? 'ALL',
        department: context?.department ?? null,
        academicYear: context?.academicYear ?? null,
        semester: context?.semester ?? null,
      },
      assets,
      innerHtml,
    );

    triggerBlobDownload(new Blob([html], { type: 'text/html;charset=utf-8;' }), `${safeName}.html`);
    return;
  }

  if (schema.type === 'json') {
    const fields = schema.fields && schema.fields.length > 0 ? schema.fields : null;
    const mapped = fields
      ? records.map((rec) => {
        const obj: Record<string, any> = {};
        fields.forEach((f) => {
          obj[f] = resolveFieldValue(rec, f);
        });
        return obj;
      })
      : records;

    triggerBlobDownload(
      new Blob([JSON.stringify({ report: template.name, data: mapped }, null, 2)], {
        type: 'application/json;charset=utf-8;',
      }),
      `${safeName}.json`
    );
  }
};
