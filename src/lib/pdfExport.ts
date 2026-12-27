// src/lib/pdfExport.ts
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { sanitizeBaseFilename } from './docPrintExport';
export { downloadTableDoc, printReport } from './docPrintExport';
import {
  getReportColumnAlignment,
  loadReportImages,
  PdfReportOptions,
  REPORT_TEMPLATE_CONFIG,
  ReportImageAssets,
  resolveReportMetadata,
  shouldUseLandscape,
} from './reportFormatters';

export type { PdfReportOptions, ReportBranchRef, ReportFormatKind } from './reportFormatters';
export {
  buildCustomReportDocumentHtml,
  buildHtmlDataTable,
  buildPrintReportHtml,
  buildWordReportHtml,
  REPORT_TEMPLATE_CONFIG,
  resolveDepartmentDisplayName,
  resolveReportMetadata,
  shouldUseLandscape,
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
  const { typography, colors, layout, assets: assetCfg, institute, footer } = REPORT_TEMPLATE_CONFIG;
  const meta = resolveReportMetadata(options);
  const isLandscape = shouldUseLandscape(options);
  const hasAddress = Boolean(institute.addressLine.trim());

  const doc = new jsPDF({
    orientation: isLandscape ? 'landscape' : 'portrait',
    unit: 'mm',
    format: layout.pageFormat,
  });

  doc.setFont(typography.pdfFontFamily, 'normal');
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = layout.pdfMarginXMm;
  const contentW = pageW - marginX * 2;

  const maxBannerW = isLandscape ? Math.min(contentW, layout.pdfMaxLandscapeBannerMm) : contentW;
  const bannerAspect = assetCfg.degreeBannerAspectRatio;
  const bannerH = maxBannerW / bannerAspect;

  const headerEndY =
    meta.formatKind === 'DIPLOMA'
      ? hasAddress ? 36 : 32
      : assets.degreeBannerDataUrl
      ? 7 + bannerH + (hasAddress ? 4.5 : 0)
      : hasAddress ? 34 : 30;
  const repeatTopMargin = Math.ceil(headerEndY + 4);

  const drawLetterheadOnPage = () => {
    doc.setTextColor(...colors.textRgb);
    if (meta.formatKind === 'DIPLOMA') {
      const boxY = 8;
      const boxH = hasAddress ? 27.5 : 24;
      const sealColW = 24;
      const textZoneX = marginX + sealColW;
      const textZoneW = contentW - sealColW;
      const cx = textZoneX + textZoneW / 2;

      doc.setDrawColor(...colors.textRgb);
      doc.setLineWidth(0.35);
      // Top, bottom, outer left, outer right border (matching reference table with no middle vertical rule)
      doc.line(marginX, boxY, marginX + contentW, boxY);
      doc.line(marginX, boxY + boxH, marginX + contentW, boxY + boxH);
      doc.line(marginX, boxY, marginX, boxY + boxH);
      doc.line(marginX + contentW, boxY, marginX + contentW, boxY + boxH);

      if (assets.diplomaSealDataUrl) {
        doc.addImage(assets.diplomaSealDataUrl, 'PNG', marginX + 2.5, boxY + 2.5, 19, 19);
      } else {
        doc.setFont(typography.pdfFontFamily, 'bold');
        doc.setFontSize(9);
        doc.text('AMRIT', marginX + sealColW / 2, boxY + boxH / 2 + 1.5, { align: 'center' });
      }

      doc.setFont(typography.pdfFontFamily, 'normal');
      doc.setFontSize(9.5);
      doc.text(meta.mantraLine, cx, boxY + 5, { align: 'center' });
      doc.text(meta.trustLine, cx, boxY + 9.2, { align: 'center' });

      doc.setFont(typography.pdfFontFamily, 'bold');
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
      if (hasAddress) {
        doc.setFont(typography.pdfFontFamily, 'normal');
        doc.setFontSize(8.2);
        doc.setTextColor(...colors.footerTextRgb);
        doc.text(institute.addressLine.trim(), cx, boxY + 24.3, { align: 'center' });
        doc.setTextColor(...colors.textRgb);
      }
      return;
    }

    if (assets.degreeBannerDataUrl) {
      const bannerX = marginX + (contentW - maxBannerW) / 2;
      doc.addImage(assets.degreeBannerDataUrl, 'JPEG', bannerX, 7, maxBannerW, bannerH);
      if (hasAddress) {
        doc.setFont(typography.pdfFontFamily, 'normal');
        doc.setFontSize(8.2);
        doc.setTextColor(...colors.footerTextRgb);
        doc.text(institute.addressLine.trim(), pageW / 2, 7 + bannerH + 3.5, { align: 'center' });
        doc.setTextColor(...colors.textRgb);
      }
      return;
    }

    // Offline/node fallback for Degree / Institute header
    const cx = pageW / 2;
    doc.setFont(typography.pdfFontFamily, 'normal');
    doc.setFontSize(9.5);
    doc.text(`${meta.mantraLine}  |  ${meta.trustLine}`, cx, 12, { align: 'center' });
    doc.setFont(typography.pdfFontFamily, 'bold');
    doc.setFontSize(13.5);
    doc.text(meta.instituteTitle, cx, 18, { align: 'center' });
    doc.setFontSize(10.5);
    doc.text(meta.departmentHeading, cx, 23.5, { align: 'center' });
    if (hasAddress) {
      doc.setFont(typography.pdfFontFamily, 'normal');
      doc.setFontSize(8.2);
      doc.setTextColor(...colors.footerTextRgb);
      doc.text(institute.addressLine.trim(), cx, 27.5, { align: 'center' });
      doc.setTextColor(...colors.textRgb);
    }
    doc.setDrawColor(...colors.textRgb);
    doc.setLineWidth(0.45);
    const ruleY = hasAddress ? 30.5 : 27.5;
    doc.line(marginX, ruleY, marginX + contentW, ruleY);
  };

  // Page 1 metadata, title, and justified summary paragraph
  let curY = repeatTopMargin + 2;
  doc.setTextColor(...colors.textRgb);

  if (meta.formatKind === 'DIPLOMA') {
    doc.setFontSize(typography.metadataPt);
    const ayLabel = 'Academic Year: ';
    const ayVal = meta.academicSessionYear;

    doc.setFont(typography.pdfFontFamily, 'bold');
    doc.text(ayLabel, marginX, curY);
    const ayLabelW = doc.getTextWidth(ayLabel);
    doc.setFont(typography.pdfFontFamily, 'normal');
    doc.text(ayVal, marginX + ayLabelW, curY);

    const semLabel = 'SEM: ';
    const semVal = meta.semesterDisplay;
    doc.setFont(typography.pdfFontFamily, 'bold');
    const semLabelW = doc.getTextWidth(semLabel);
    doc.setFont(typography.pdfFontFamily, 'normal');
    const semValW = doc.getTextWidth(semVal);
    const semStartX = pageW * 0.53 - (semLabelW + semValW) / 2;
    doc.setFont(typography.pdfFontFamily, 'bold');
    doc.text(semLabel, semStartX, curY);
    doc.setFont(typography.pdfFontFamily, 'normal');
    doc.text(semVal, semStartX + semLabelW, curY);

    const dateLabel = 'Date: - ';
    doc.setFont(typography.pdfFontFamily, 'normal');
    const dateValW = doc.getTextWidth(meta.dateDisplay);
    doc.setFont(typography.pdfFontFamily, 'bold');
    const dateLabelW = doc.getTextWidth(dateLabel);
    doc.text(dateLabel, pageW - marginX - dateValW - dateLabelW, curY);
    doc.setFont(typography.pdfFontFamily, 'normal');
    doc.text(meta.dateDisplay, pageW - marginX - dateValW, curY);

    curY += 8;
    doc.setFont(typography.pdfFontFamily, 'bold');
    doc.setFontSize(typography.titlePt);
    const titleStr = `TITLE : - ${meta.reportTitle.toUpperCase()}`;
    const titleLines = doc.splitTextToSize(titleStr, contentW) as string[];
    doc.text(titleLines, pageW / 2, curY, { align: 'center' });
    curY += titleLines.length * 5.2 + 1.5;
  } else {
    doc.setFont(typography.pdfFontFamily, 'bold');
    doc.setFontSize(typography.metadataPt);
    const rightDate = `DATE:- ${meta.dateDisplay}`;
    const rightDateW = doc.getTextWidth(rightDate) + 6;
    doc.text(rightDate, pageW - marginX, curY, { align: 'right' });

    const leftDept = `DEPARTMENT : - ${meta.departmentHeading}`;
    const deptLines = doc.splitTextToSize(leftDept, Math.max(60, contentW - rightDateW)) as string[];
    doc.text(deptLines, marginX, curY);
    curY += deptLines.length * 5 + 3.5;

    doc.setFont(typography.pdfFontFamily, 'bold');
    doc.setFontSize(typography.titlePt);
    const titleStr = `TITLE:- ${meta.reportTitle.toUpperCase()}`;
    const titleLines = doc.splitTextToSize(titleStr, contentW) as string[];
    doc.text(titleLines, pageW / 2, curY, { align: 'center' });
    curY += titleLines.length * 5.2 + 1.5;
  }

  if (meta.filterSummaryLine) {
    doc.setFont(typography.pdfFontFamily, 'normal');
    doc.setFontSize(typography.filterPt);
    doc.setTextColor(...colors.filterTextRgb);
    const filterLines = doc.splitTextToSize(meta.filterSummaryLine, contentW) as string[];
    doc.text(filterLines, pageW / 2, curY, { align: 'center' });
    curY += filterLines.length * 4.2 + 2;
  }

  // Mandatory Justified Times New Roman Summary Paragraph
  doc.setFont(typography.pdfFontFamily, 'normal');
  doc.setFontSize(typography.summaryPt);
  doc.setTextColor(...colors.textRgb);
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
      font: typography.pdfFontFamily,
      fontSize:
        options.columns.length > layout.wideColumnThreshold
          ? typography.pdfTableWideBodyPt
          : typography.pdfTableBodyPt,
      cellPadding: 2.2,
      textColor: [...colors.textRgb],
      lineColor: [...colors.textRgb],
      lineWidth: layout.pdfBorderWidthMm,
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      font: typography.pdfFontFamily,
      fontStyle: 'bold',
      fillColor: [...colors.headerBgRgb],
      textColor: [...colors.textRgb],
      lineColor: [...colors.textRgb],
      lineWidth: layout.pdfHeaderBorderWidthMm,
      halign: 'center',
    },
    alternateRowStyles: {
      fillColor: [...colors.altRowBgRgb],
    },
    columnStyles,
    margin: { top: repeatTopMargin, bottom: layout.pdfBottomMarginMm, left: marginX, right: marginX },
  });

  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    drawLetterheadOnPage();

    doc.setDrawColor(...colors.footerRuleRgb);
    doc.setLineWidth(layout.pdfBorderWidthMm);
    doc.line(marginX, pageH - 12, pageW - marginX, pageH - 12);

    doc.setFont(typography.pdfFontFamily, 'normal');
    doc.setFontSize(typography.footerPt);
    doc.setTextColor(...colors.footerTextRgb);
    doc.text(
      `${meta.departmentHeading}  |  ${meta.courseLabel}  |  Generated: ${meta.dateDisplay}`,
      marginX,
      pageH - 7.5,
    );
    if (footer.showPageNumbers) {
      doc.text(footer.formatPageNumber(i, pageCount), pageW - marginX, pageH - 7.5, { align: 'right' });
    }
  }

  return doc;
}

export const downloadTablePdf = async (options: PdfReportOptions): Promise<void> => {
  const assets = await loadReportImages();
  const doc = buildTablePdfDoc(options, assets);
  const safeBase = sanitizeBaseFilename(options.title, options.filename);
  doc.save(`${safeBase}.pdf`);
};
