// src/lib/docPrintExport.ts
import { triggerBlobDownload } from './exportUtils';
import {
  buildPrintReportHtml,
  buildWordReportHtml,
  loadReportImages,
  PdfReportOptions,
} from './reportFormatters';

export function sanitizeBaseFilename(title: string, filename?: string): string {
  const raw = (filename || title || 'report').trim();
  const withoutExt = raw.replace(/\.(pdf|docx?|html?)$/i, '');
  return (withoutExt.replace(/[^a-z0-9_-]/gi, '_').toLowerCase()) || 'report';
}

/**
 * Exports a formatted Microsoft Word (.doc) document without loading jsPDF/canvg bundles.
 */
export const downloadTableDoc = async (options: PdfReportOptions): Promise<void> => {
  const assets = await loadReportImages();
  const html = buildWordReportHtml(options, assets);
  const safeBase = sanitizeBaseFilename(options.title, options.filename);
  const blob = new Blob(['\ufeff', html], { type: 'application/msword;charset=utf-8' });
  triggerBlobDownload(blob, `${safeBase}.doc`);
};

let activePrintCleanup: (() => void) | null = null;

/**
 * Renders formatted HTML into the hidden print portal and opens browser print dialog without jsPDF.
 */
export const printReport = async (options?: PdfReportOptions): Promise<void> => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!options) {
    window.print();
    return;
  }

  if (activePrintCleanup) {
    activePrintCleanup();
  }

  const assets = await loadReportImages();
  const html = buildPrintReportHtml(options, assets);
  const isLandscape =
    options.orientation === 'landscape' ||
    (options.orientation !== 'portrait' && options.columns.length > 7);

  let portal = document.getElementById('e-institute-print-portal');
  if (!portal) {
    portal = document.createElement('div');
    portal.id = 'e-institute-print-portal';
    document.body.appendChild(portal);
  }
  portal.innerHTML = html;

  let pageStyle = document.getElementById('einst-print-page-style');
  if (!pageStyle) {
    pageStyle = document.createElement('style');
    pageStyle.id = 'einst-print-page-style';
    document.head.appendChild(pageStyle);
  }
  pageStyle.textContent = `@media print { @page { size: A4 ${isLandscape ? 'landscape' : 'portrait'}; margin: 11mm 12mm 14mm 12mm; } }`;

  document.body.classList.add('einst-formatted-print');

  let cleaned = false;
  let fallbackTimer: number | null = null;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
    document.body.classList.remove('einst-formatted-print');
    if (portal) portal.innerHTML = '';
    window.removeEventListener('afterprint', cleanup);
    if (activePrintCleanup === cleanup) {
      activePrintCleanup = null;
    }
  };
  activePrintCleanup = cleanup;
  window.addEventListener('afterprint', cleanup);

  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

  try {
    window.print();
  } finally {
    fallbackTimer = window.setTimeout(cleanup, 45000);
  }
};
