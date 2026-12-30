// src/lib/eventNaacReports.ts
import { BranchRow } from './adminHelpers';
import {
  ConsolidatedEventNaacReport,
  EventNaacAnalytics,
  EventRecord,
  EventReportSummary,
  NAAC_FORMULA_NOTE,
  NAAC_TEMPLATE_DISCLAIMER,
} from './eventManagementHelpers';
import { downloadTablePdf } from './pdfExport';
import { downloadTableExcel, triggerBlobDownload } from './exportUtils';
import { buildCustomReportDocumentHtml, loadReportImages } from './reportFormatters';
import { escapeHtml } from './security';

export const NAAC_REPORT_TYPES = [
  { key: 'EVENT_FEEDBACK', label: 'Event-wise Feedback Report' },
  { key: 'SPEAKER_EVALUATION', label: 'Speaker Evaluation Report' },
  { key: 'CONTENT_LEARNING', label: 'Content & Learning Outcomes Report' },
  { key: 'EVENT_ORGANIZATION', label: 'Event Organization Report' },
  { key: 'OVERALL_SATISFACTION', label: 'Overall Satisfaction Report' },
  { key: 'STUDENT_SUGGESTIONS', label: 'Student Suggestions Report' },
] as const;

export type NaacReportType = (typeof NAAC_REPORT_TYPES)[number]['key'];

function formatScore(val: number | null | undefined): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(2) : '-';
}

function formatPct(val: number | null | undefined): string {
  return typeof val === 'number' && Number.isFinite(val) ? `${val.toFixed(2)}%` : '-';
}

function buildReportData(
  type: NaacReportType,
  ev: EventRecord,
  summary: EventReportSummary,
  analytics: EventNaacAnalytics
): { title: string; columns: string[]; rows: (string | number)[][]; summaryParagraph: string } {
  const speakerLine = [ev.speaker_name, ev.speaker_designation, ev.speaker_organization]
    .filter(Boolean)
    .join(', ') || '-';
  const baseSummary =
    `Event: ${ev.title} | Date: ${ev.activity_date} | Resource Person: ${speakerLine} | ` +
    `Academic Year: ${ev.academic_year || '-'} | Eligible Students: ${summary.total_eligible} | ` +
    `Feedback Responses: ${analytics.total_responses} | Attendance Recorded: ${summary.total_attendance_recorded} | ` +
    `Attendance Verified: ${summary.total_attendance_verified}. ${NAAC_FORMULA_NOTE} ${NAAC_TEMPLATE_DISCLAIMER}`;

  if (type === 'SPEAKER_EVALUATION') {
    const qs = analytics.questions.filter((q) => q.naac_dimension === 'SPEAKER');
    return {
      title: `Speaker Evaluation Report — ${ev.title}`,
      columns: ['Question', 'Valid (n)', 'Blank', 'Avg (/5)', 'Score %'],
      rows: qs.map((q) => [q.question_text, q.valid_count, q.blank_count, formatScore(q.avg_rating), formatPct(q.score_pct)]),
      summaryParagraph: `${baseSummary} Speaker Dimension Avg: ${formatScore(analytics.dimensions.SPEAKER?.avg_rating)}/5 (n=${analytics.dimensions.SPEAKER?.valid_count ?? 0}).`,
    };
  }

  if (type === 'CONTENT_LEARNING') {
    const qs = analytics.questions.filter((q) => q.naac_dimension === 'CONTENT');
    return {
      title: `Content & Learning Outcomes Report — ${ev.title}`,
      columns: ['Question', 'Valid (n)', 'Blank', 'Avg (/5)', 'Score %'],
      rows: qs.map((q) => [q.question_text, q.valid_count, q.blank_count, formatScore(q.avg_rating), formatPct(q.score_pct)]),
      summaryParagraph: `${baseSummary} Content Dimension Avg: ${formatScore(analytics.dimensions.CONTENT?.avg_rating)}/5 (n=${analytics.dimensions.CONTENT?.valid_count ?? 0}).`,
    };
  }

  if (type === 'EVENT_ORGANIZATION') {
    const qs = analytics.questions.filter((q) => q.naac_dimension === 'ORGANIZATION');
    return {
      title: `Event Organization Report — ${ev.title}`,
      columns: ['Question', 'Valid (n)', 'Blank', 'Avg (/5)', 'Score %'],
      rows: qs.map((q) => [q.question_text, q.valid_count, q.blank_count, formatScore(q.avg_rating), formatPct(q.score_pct)]),
      summaryParagraph: `${baseSummary} Organization Dimension Avg: ${formatScore(analytics.dimensions.ORGANIZATION?.avg_rating)}/5 (n=${analytics.dimensions.ORGANIZATION?.valid_count ?? 0}).`,
    };
  }

  if (type === 'OVERALL_SATISFACTION') {
    const rows: (string | number)[][] = [
      ['Speaker Evaluation', analytics.dimensions.SPEAKER?.valid_count ?? 0, formatScore(analytics.dimensions.SPEAKER?.avg_rating), formatPct(analytics.dimensions.SPEAKER?.score_pct)],
      ['Content & Learning Outcomes', analytics.dimensions.CONTENT?.valid_count ?? 0, formatScore(analytics.dimensions.CONTENT?.avg_rating), formatPct(analytics.dimensions.CONTENT?.score_pct)],
      ['Event Organization', analytics.dimensions.ORGANIZATION?.valid_count ?? 0, formatScore(analytics.dimensions.ORGANIZATION?.avg_rating), formatPct(analytics.dimensions.ORGANIZATION?.score_pct)],
      ['Overall Event Rating', analytics.dimensions.OVERALL?.valid_count ?? 0, formatScore(analytics.dimensions.OVERALL?.avg_rating), formatPct(analytics.dimensions.OVERALL?.score_pct)],
      ['Would Recommend Future Sessions (Yes)', analytics.recommendation.valid_count, `${analytics.recommendation.yes_count} Yes`, formatPct(analytics.recommendation.recommendation_pct)],
    ];
    return {
      title: `Overall Satisfaction Report — ${ev.title}`,
      columns: ['Metric / Dimension', 'Valid (n)', 'Average / Count', 'Percentage'],
      rows,
      summaryParagraph: baseSummary,
    };
  }

  if (type === 'STUDENT_SUGGESTIONS') {
    return {
      title: `Student Suggestions Report — ${ev.title}`,
      columns: ['Prompt', 'Student Comment', 'Submitted Date'],
      rows: analytics.comments.map((c) => [
        c.question_text,
        c.comment,
        c.submitted_at ? new Date(c.submitted_at).toLocaleDateString() : '-',
      ]),
      summaryParagraph: baseSummary,
    };
  }

  return {
    title: `Event-wise Feedback Report — ${ev.title}`,
    columns: ['Section', 'Question', 'Valid (n)', 'Blank', 'Avg (/5)', 'Score %'],
    rows: analytics.questions.map((q) => [
      q.section_title,
      q.question_text,
      q.valid_count,
      q.blank_count,
      formatScore(q.avg_rating),
      formatPct(q.score_pct),
    ]),
    summaryParagraph: baseSummary,
  };
}

export async function exportEventNaacPdf(
  type: NaacReportType,
  ev: EventRecord,
  summary: EventReportSummary,
  analytics: EventNaacAnalytics,
  branches: BranchRow[]
): Promise<void> {
  const data = buildReportData(type, ev, summary, analytics);
  await downloadTablePdf({
    title: data.title,
    subtitle: `${ev.title} (${ev.activity_date})`,
    columns: data.columns,
    rows: data.rows,
    filename: `naac_${type.toLowerCase()}_${ev.activity_date}`,
    academicLevel: ev.academic_level ?? null,
    department: ev.target_branch ?? null,
    branchId: ev.branch_id ?? null,
    branches,
    academicYear: ev.academic_year ?? ev.target_year ?? null,
    semester: ev.target_semester ?? null,
    className: ev.target_class ?? null,
    summaryParagraph: data.summaryParagraph,
    orientation: 'auto',
  });
}

export async function exportEventNaacExcel(
  type: NaacReportType,
  ev: EventRecord,
  summary: EventReportSummary,
  analytics: EventNaacAnalytics
): Promise<void> {
  const data = buildReportData(type, ev, summary, analytics);
  await downloadTableExcel({
    title: data.title,
    filtersSummary: `${ev.activity_date} | ${ev.target_branch || 'Campus'} | ${NAAC_TEMPLATE_DISCLAIMER}`,
    columns: data.columns,
    rows: data.rows,
    filename: `naac_${type.toLowerCase()}_${ev.activity_date}`,
    sheetName: 'NAAC Report',
  });
}

export async function printEventNaacHtml(
  type: NaacReportType,
  ev: EventRecord,
  summary: EventReportSummary,
  analytics: EventNaacAnalytics,
  branches: BranchRow[]
): Promise<void> {
  const data = buildReportData(type, ev, summary, analytics);
  const assets = await loadReportImages();
  const tableRowsHtml = data.rows
    .map(
      (row) =>
        `<tr>${row.map((cell) => `<td style="border:0.75pt solid #000;padding:4pt 6pt;font-size:9.5pt;">${escapeHtml(String(cell))}</td>`).join('')}</tr>`
    )
    .join('');
  const headerHtml = data.columns
    .map((c) => `<th style="border:0.75pt solid #000;padding:5pt 6pt;font-size:9.5pt;background:#f3f4f6;">${escapeHtml(c)}</th>`)
    .join('');
  const bodyHtml = `
    <table class="einst-data-table" style="width:100%;border-collapse:collapse;margin-top:8pt;">
      <thead><tr>${headerHtml}</tr></thead>
      <tbody>${tableRowsHtml || `<tr><td colspan="${data.columns.length}" style="text-align:center;padding:8pt;">No valid responses recorded.</td></tr>`}</tbody>
    </table>
    <p style="margin-top:10pt;font-size:8.5pt;font-style:italic;">${escapeHtml(NAAC_TEMPLATE_DISCLAIMER)}</p>
  `;
  const html = buildCustomReportDocumentHtml(
    {
      title: data.title,
      subtitle: `${ev.title} (${ev.activity_date})`,
      columns: data.columns,
      rows: data.rows,
      academicLevel: ev.academic_level ?? null,
      department: ev.target_branch ?? null,
      branchId: ev.branch_id ?? null,
      branches,
      academicYear: ev.academic_year ?? ev.target_year ?? null,
      semester: ev.target_semester ?? null,
      className: ev.target_class ?? null,
      summaryParagraph: data.summaryParagraph,
    },
    assets,
    bodyHtml
  );
  triggerBlobDownload(new Blob([html], { type: 'text/html;charset=utf-8;' }), `naac_${type.toLowerCase()}_${ev.activity_date}.html`);
}

export async function exportConsolidatedNaacPdf(
  report: ConsolidatedEventNaacReport,
  filtersLabel: string,
  branches: BranchRow[],
  selectedBranchId?: string | null
): Promise<void> {
  const rows = report.events.map((e) => [
    e.title,
    e.event_category,
    e.activity_date,
    e.speaker_name || '-',
    e.summary.total_eligible,
    e.summary.total_attendance_recorded,
    e.summary.total_attendance_verified,
    e.analytics.total_responses,
    formatScore(e.analytics.dimensions.SPEAKER?.avg_rating),
    formatScore(e.analytics.dimensions.CONTENT?.avg_rating),
    formatScore(e.analytics.dimensions.ORGANIZATION?.avg_rating),
    formatScore(e.analytics.dimensions.OVERALL?.avg_rating),
    formatPct(e.analytics.recommendation.recommendation_pct),
  ]);
  await downloadTablePdf({
    title: 'Consolidated Academic Event Feedback Report',
    subtitle: filtersLabel || 'All Authorized Events',
    columns: [
      'Event',
      'Category',
      'Date',
      'Speaker',
      'Eligible',
      'Att. Rec.',
      'Att. Ver.',
      'Responses',
      'Speaker /5',
      'Content /5',
      'Org /5',
      'Overall /5',
      'Rec %',
    ],
    rows,
    filename: `consolidated_naac_event_report_${new Date().toISOString().slice(0, 10)}`,
    branchId: selectedBranchId ?? null,
    branches,
    summaryParagraph: `Generated: ${new Date(report.generated_at).toLocaleString()} | Total Events: ${report.events.length}. ${NAAC_FORMULA_NOTE} ${NAAC_TEMPLATE_DISCLAIMER}`,
    orientation: 'landscape',
  });
}
