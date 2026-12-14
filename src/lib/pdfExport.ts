// src/lib/pdfExport.ts
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { sanitizeBaseFilename } from './docPrintExport';
export { downloadTableDoc, printReport } from './docPrintExport';
import {
  getReportColumnAlignment,
  loadReportImages,
  PdfReportOptions,
  ReportImageAssets,
  resolveReportMetadata,
} from './reportFormatters';

export type { PdfReportOptions, ReportBranchRef, ReportFormatKind } from './reportFormatters';
export {
  buildPrintReportHtml,
  buildWordReportHtml,
  resolveDepartmentDisplayName,
  resolveReportMetadata,
} from './reportFormatters';

/**
 * Builds the reference-formatted PDF document using Times New Roman,
 * Diploma/Degree header differentiation, dynamic department heading,
 * justified body paragraph, repeating table headers, and page numbers.
 */
export function buildTablePdfDoc(
  options: PdfReportOptions,
  assets: ReportImageAssets = { diplomaSealDataUrl: null, degreeBannerDataUrl: null },
): jsPDF {
  const meta = resolveReportMetadata(options);
  const isLandscape =
    options.orientation === 'landscape' ||
    (options.orientation !== 'portrait' && options.columns.length > 7);

  const doc = new jsPDF({
    orientation: isLandscape ? 'landscape' : 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  doc.setFont('times', 'normal');
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentW = pageW - marginX * 2;

  const maxBannerW = isLandscape ? Math.min(contentW, 195) : contentW;
  const bannerAspect = 1264 / 255;
  const bannerH = maxBannerW / bannerAspect;

  const headerEndY =
    meta.formatKind === 'DIPLOMA'
      ? 32
      : assets.degreeBannerDataUrl
      ? 7 + bannerH
      : 30;
  const repeatTopMargin = Math.ceil(headerEndY + 4);

  const drawLetterheadOnPage = () => {
    doc.setTextColor(0, 0, 0);
    if (meta.formatKind === 'DIPLOMA') {
      const boxY = 8;
      const boxH = 24;
      const sealColW = 24;
      const textZoneX = marginX + sealColW;
      const textZoneW = contentW - sealColW;
      const cx = textZoneX + textZoneW / 2;

      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.35);
      // Top, bottom, outer left, outer right border (matching reference table with no middle vertical rule)
      doc.line(marginX, boxY, marginX + contentW, boxY);
      doc.line(marginX, boxY + boxH, marginX + contentW, boxY + boxH);
      doc.line(marginX, boxY, marginX, boxY + boxH);
      doc.line(marginX + contentW, boxY, marginX + contentW, boxY + boxH);

      if (assets.diplomaSealDataUrl) {
        doc.addImage(assets.diplomaSealDataUrl, 'PNG', marginX + 2.5, boxY + 2.5, 19, 19);
      } else {
        doc.setFont('times', 'bold');
        doc.setFontSize(9);
        doc.text('AMRIT', marginX + sealColW / 2, boxY + boxH / 2 + 1.5, { align: 'center' });
      }

      doc.setFont('times', 'normal');
      doc.setFontSize(9.5);
      doc.text(meta.mantraLine, cx, boxY + 5, { align: 'center' });
      doc.text(meta.trustLine, cx, boxY + 9.2, { align: 'center' });

      doc.setFont('times', 'bold');
      let instFont = 12.5;
      doc.setFontSize(instFont);
      while (doc.getTextWidth(meta.instituteTitle) > textZoneW - 6 && instFont > 9.5) {
        instFont -= 0.5;
        doc.setFontSize(instFont);
      }
      doc.text(meta.instituteTitle, cx, boxY + 14.3, { align: 'center' });

      let deptFont = 10.5;
      doc.setFontSize(deptFont);
      while (doc.getTextWidth(meta.departmentHeading) > textZoneW - 6 && deptFont > 8.5) {
        deptFont -= 0.5;
        doc.setFontSize(deptFont);
      }
      doc.text(meta.departmentHeading, cx, boxY + 19.6, { align: 'center' });
      return;
    }

    if (assets.degreeBannerDataUrl) {
      const bannerX = marginX + (contentW - maxBannerW) / 2;
      doc.addImage(assets.degreeBannerDataUrl, 'JPEG', bannerX, 7, maxBannerW, bannerH);
      return;
    }

    // Offline/node fallback for Degree / Institute header
    const cx = pageW / 2;
    doc.setFont('times', 'normal');
    doc.setFontSize(9.5);
    doc.text(`${meta.mantraLine}  |  ${meta.trustLine}`, cx, 12, { align: 'center' });
    doc.setFont('times', 'bold');
    doc.setFontSize(13.5);
    doc.text(meta.instituteTitle, cx, 18, { align: 'center' });
    doc.setFontSize(10.5);
    doc.text(meta.departmentHeading, cx, 23.5, { align: 'center' });
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.45);
    doc.line(marginX, 27.5, marginX + contentW, 27.5);
  };

  // Page 1 metadata, title, and justified summary paragraph
  let curY = repeatTopMargin + 2;
  doc.setTextColor(0, 0, 0);

  if (meta.formatKind === 'DIPLOMA') {
    doc.setFontSize(11);
    const ayLabel = 'Academic Year: ';
    const ayVal = meta.academicSessionYear;

    doc.setFont('times', 'bold');
    doc.text(ayLabel, marginX, curY);
    const ayLabelW = doc.getTextWidth(ayLabel);
    doc.setFont('times', 'normal');
    doc.text(ayVal, marginX + ayLabelW, curY);

    const semLabel = 'SEM: ';
    const semVal = meta.semesterDisplay;
    doc.setFont('times', 'bold');
    const semLabelW = doc.getTextWidth(semLabel);
    doc.setFont('times', 'normal');
    const semValW = doc.getTextWidth(semVal);
    const semStartX = pageW * 0.53 - (semLabelW + semValW) / 2;
    doc.setFont('times', 'bold');
    doc.text(semLabel, semStartX, curY);
    doc.setFont('times', 'normal');
    doc.text(semVal, semStartX + semLabelW, curY);

    const dateLabel = 'Date: - ';
    doc.setFont('times', 'normal');
    const dateValW = doc.getTextWidth(meta.dateDisplay);
    doc.setFont('times', 'bold');
    const dateLabelW = doc.getTextWidth(dateLabel);
    doc.text(dateLabel, pageW - marginX - dateValW - dateLabelW, curY);
    doc.setFont('times', 'normal');
    doc.text(meta.dateDisplay, pageW - marginX - dateValW, curY);

    curY += 8;
    doc.setFont('times', 'bold');
    doc.setFontSize(12);
    const titleStr = `TITLE : - ${meta.reportTitle.toUpperCase()}`;
    const titleLines = doc.splitTextToSize(titleStr, contentW) as string[];
    doc.text(titleLines, pageW / 2, curY, { align: 'center' });
    curY += titleLines.length * 5.2 + 1.5;
  } else {
    doc.setFont('times', 'bold');
    doc.setFontSize(11);
    const rightDate = `DATE:- ${meta.dateDisplay}`;
    const rightDateW = doc.getTextWidth(rightDate) + 6;
    doc.text(rightDate, pageW - marginX, curY, { align: 'right' });

    const leftDept = `DEPARTMENT : - ${meta.departmentHeading}`;
    const deptLines = doc.splitTextToSize(leftDept, Math.max(60, contentW - rightDateW)) as string[];
    doc.text(deptLines, marginX, curY);
    curY += deptLines.length * 5 + 3.5;

    doc.setFont('times', 'bold');
    doc.setFontSize(12);
    const titleStr = `TITLE:- ${meta.reportTitle.toUpperCase()}`;
    const titleLines = doc.splitTextToSize(titleStr, contentW) as string[];
    doc.text(titleLines, pageW / 2, curY, { align: 'center' });
    curY += titleLines.length * 5.2 + 1.5;
  }

  if (meta.filterSummaryLine) {
    doc.setFont('times', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(45, 55, 72);
    const filterLines = doc.splitTextToSize(meta.filterSummaryLine, contentW) as string[];
    doc.text(filterLines, pageW / 2, curY, { align: 'center' });
    curY += filterLines.length * 4.2 + 2;
  }

  // Mandatory Justified Times New Roman Summary Paragraph
  doc.setFont('times', 'normal');
  doc.setFontSize(10.5);
  doc.setTextColor(0, 0, 0);
  const summaryLines = doc.splitTextToSize(meta.summaryParagraph, contentW) as string[];
  doc.text(meta.summaryParagraph, marginX, curY + 1, {
    maxWidth: contentW,
    align: 'justify',
  });
  curY += summaryLines.length * 4.8 + 4.5;

  const columnStyles: Record<number, { halign: 'left' | 'center' | 'right' }> = {};
  options.columns.forEach((col, idx) => {
    columnStyles[idx] = { halign: getReportColumnAlignment(col, options.rows, idx) };
  });

  const safeBody =
    options.rows.length > 0
      ? options.rows.map((r) => r.map((v) => (v === null || v === undefined || v === '' ? '-' : String(v))))
      : [
          [
            {
              content: 'No records available for the selected filters.',
              colSpan: Math.max(1, options.columns.length),
              styles: { halign: 'center' as const, fontStyle: 'italic' as const },
            },
          ],
        ];

  autoTable(doc, {
    startY: curY,
    head: [options.columns],
    body: safeBody,
    theme: 'grid',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    styles: {
      font: 'times',
      fontSize: options.columns.length > 8 ? 8 : 9,
      cellPadding: 2.2,
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.25,
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      font: 'times',
      fontStyle: 'bold',
      fillColor: [241, 245, 249],
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.3,
      halign: 'center',
    },
    alternateRowStyles: {
      fillColor: [250, 250, 250],
    },
    columnStyles,
    margin: { top: repeatTopMargin, bottom: 16, left: marginX, right: marginX },
  });

  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    drawLetterheadOnPage();

    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageH - 12, pageW - marginX, pageH - 12);

    doc.setFont('times', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(55, 65, 81);
    doc.text(
      `${meta.departmentHeading}  |  ${meta.courseLabel}  |  Generated: ${meta.dateDisplay}`,
      marginX,
      pageH - 7.5,
    );
    doc.text(`Page ${i} of ${pageCount}`, pageW - marginX, pageH - 7.5, { align: 'right' });
  }

  return doc;
}

export const downloadTablePdf = async (options: PdfReportOptions): Promise<void> => {
  const assets = await loadReportImages();
  const doc = buildTablePdfDoc(options, assets);
  const safeBase = sanitizeBaseFilename(options.title, options.filename);
  doc.save(`${safeBase}.pdf`);
};
