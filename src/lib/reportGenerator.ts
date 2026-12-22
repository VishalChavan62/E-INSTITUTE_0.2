// src/lib/reportGenerator.ts
import { triggerBlobDownload } from './exportUtils';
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
    let html = sanitizeReportHtmlTemplate(schema.html ?? '<html><body>{{rows}}</body></html>');
    const keys = records.length > 0 ? Object.keys(records[0]) : [];
    const tableHtml = `
      <table border="1" cellspacing="0" cellpadding="6" style="width:100%;border-collapse:collapse;border:1pt solid #000000;font-family:'Times New Roman',Times,serif;font-size:10pt;">
        <thead style="display:table-header-group;"><tr>${keys.map((k) => `<th style="border:1pt solid #000000;background:#f1f5f9;padding:5pt 6pt;font-weight:bold;">${escapeHtml(k)}</th>`).join('')}</tr></thead>
        <tbody>
          ${records
            .map(
              (r) =>
                `<tr style="page-break-inside:avoid;">${keys.map((k) => `<td style="border:1pt solid #000000;padding:4.5pt 6pt;">${escapeHtml(String(r[k] ?? ''))}</td>`).join('')}</tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;
    const deptText = context?.department ? escapeHtml(context.department) : 'All Departments';
    const courseText = escapeHtml(context?.academicLevel ?? 'ALL');
    const yearText = context?.academicYear ? escapeHtml(context.academicYear) : 'All';
    const semText = context?.semester ? escapeHtml(String(context.semester)) : 'All';
    const baseStyle = `<style>body,p,td,th,div{font-family:"Times New Roman",Times,serif;color:#000000;}p{text-align:justify;line-height:1.45;}@media print{thead{display:table-header-group;}tr{page-break-inside:avoid;}}</style>`;
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${baseStyle}</head>`);
    } else {
      html = `${baseStyle}${html}`;
    }

    html = html
      .replace(/\{\{title\}\}/gi, escapeHtml(template.name))
      .replace(/\{\{generated_at\}\}/gi, escapeHtml(new Date().toLocaleString()))
      .replace(/\{\{department\}\}/gi, deptText)
      .replace(/\{\{course_type\}\}/gi, courseText)
      .replace(/\{\{academic_year\}\}/gi, yearText)
      .replace(/\{\{semester\}\}/gi, semText)
      .replace(/\{\{rows\}\}/gi, tableHtml);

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
