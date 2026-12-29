import type { AcademicLevel } from './adminHelpers';

export type ReportFormatKind = 'DIPLOMA' | 'DEGREE' | 'INSTITUTE';

export interface ReportBranchRef {
  id: string;
  branch_name: string;
  academic_level?: AcademicLevel | null;
}

export interface PdfReportOptions {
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
  className?: string | null;
  periodLabel?: string | null;
  dateLabel?: string | null;
  summaryParagraph?: string | null;
  orientation?: 'portrait' | 'landscape' | 'auto';
}

export interface ReportImageAssets {
  diplomaSealDataUrl: string | null;
  degreeBannerDataUrl: string | null;
}

export interface ResolvedReportMetadata {
  formatKind: ReportFormatKind;
  courseLabel: string;
  mantraLine: string;
  trustLine: string;
  instituteTitle: string;
  branchShortName: string;
  departmentCoreName: string;
  departmentHeading: string;
  academicSessionYear: string;
  academicYearDisplay: string;
  semesterNumber: number | null;
  semesterParity: 'ODD' | 'EVEN' | 'ALL' | null;
  semesterDisplay: string;
  dateDisplay: string;
  reportTitle: string;
  filterSummaryLine: string;
  summaryParagraph: string;
}

/**
 * Single centralized report template configuration controlling ALL PDF, DOC, Print, HTML,
 * and default Excel headers across E-INSTITUTE. Edit this object once to update every report.
 */
export const REPORT_TEMPLATE_CONFIG = {
  institute: {
    name: 'Atma Malik Institute of Technology & Research (AMRIT)',
    mantraLine: '!! Sabka Malik Atma !!',
    trustLine: "Vishwatmak Jangli Maharaj Ashram Trust's",
    addressLine: '', // Optional institute address; when set, renders across all PDF/DOC/Print/HTML reports.
  },
  assets: {
    diplomaSealUrl: '/reports/amrit-seal.png',
    degreeBannerUrl: '/reports/amrit-degree-banner.jpg',
    degreeBannerAspectRatio: 1264 / 255,
  },
  typography: {
    htmlFontFamily: "'Times New Roman', Times, serif",
    pdfFontFamily: 'times',
    titlePt: 12,
    metadataPt: 11,
    filterPt: 9.5,
    summaryPt: 10.5,
    tableHeaderPt: 10,
    tableBodyPt: 9.5,
    footerPt: 8.5,
    pdfTableBodyPt: 9,
    pdfTableWideBodyPt: 8,
  },
  colors: {
    text: '#000000',
    mutedText: '#333333',
    filterText: '#222222',
    tableHeaderBg: '#f1f5f9',
    tableAltRowBg: '#fafafa',
    border: '#000000',
    footerRule: '#94a3b8',
    textRgb: [0, 0, 0] as readonly [number, number, number],
    headerBgRgb: [241, 245, 249] as readonly [number, number, number],
    altRowBgRgb: [250, 250, 250] as readonly [number, number, number],
    filterTextRgb: [45, 55, 72] as readonly [number, number, number],
    footerTextRgb: [55, 65, 81] as readonly [number, number, number],
    footerRuleRgb: [148, 163, 184] as readonly [number, number, number],
  },
  layout: {
    pageFormat: 'a4' as const,
    pdfMarginXMm: 14,
    pdfBottomMarginMm: 16,
    pdfBorderWidthMm: 0.25,
    pdfHeaderBorderWidthMm: 0.3,
    pdfMaxLandscapeBannerMm: 195,
    printPageMarginCss: '11mm 12mm 14mm 12mm',
    wordDiplomaMarginCss: '36mm 14mm 18mm 14mm',
    wordDegreeMarginCss: '38mm 18mm 20mm 18mm',
    landscapeColumnThreshold: 7,
    wideColumnThreshold: 8,
  },
  footer: {
    showPageNumbers: true,
    formatPageNumber: (page: number, total: number) => `Page ${page} of ${total}`,
  },
} as const;

export function shouldUseLandscape(
  options: Pick<PdfReportOptions, 'orientation' | 'columns'>,
): boolean {
  return (
    options.orientation === 'landscape' ||
    (options.orientation !== 'portrait' &&
      options.columns.length > REPORT_TEMPLATE_CONFIG.layout.landscapeColumnThreshold)
  );
}

const DEFAULT_INSTITUTE_NAME = REPORT_TEMPLATE_CONFIG.institute.name;
const DEFAULT_MANTRA = REPORT_TEMPLATE_CONFIG.institute.mantraLine;
const DEFAULT_TRUST = REPORT_TEMPLATE_CONFIG.institute.trustLine;

const DEPARTMENT_DISPLAY_MAP: Record<string, string> = {
  computer: 'Computer Engineering',
  comp: 'Computer Engineering',
  co: 'Computer Engineering',
  'computer engineering': 'Computer Engineering',
  'computer eng': 'Computer Engineering',
  if: 'Information Technology',
  it: 'Information Technology',
  'information technology': 'Information Technology',
  aiml: 'Artificial Intelligence and Machine Learning',
  'ai&ml': 'Artificial Intelligence and Machine Learning',
  'ai & ml': 'Artificial Intelligence and Machine Learning',
  'artificial intelligence and machine learning': 'Artificial Intelligence and Machine Learning',
  'artificial intelligence & machine learning': 'Artificial Intelligence and Machine Learning',
  'aiml engineering': 'Artificial Intelligence and Machine Learning',
  civil: 'Civil Engineering',
  ce: 'Civil Engineering',
  'civil engineering': 'Civil Engineering',
  mechanical: 'Mechanical Engineering',
  mech: 'Mechanical Engineering',
  me: 'Mechanical Engineering',
  'mechanical engineering': 'Mechanical Engineering',
  'cs-iot': 'Computer Science and Engineering (CS-IOT)',
  'cse-iot': 'Computer Science and Engineering (CS-IOT)',
  'cs iot': 'Computer Science and Engineering (CS-IOT)',
  'cse (iot)': 'Computer Science and Engineering (CS-IOT)',
  'computer science and engineering (cs-iot)': 'Computer Science and Engineering (CS-IOT)',
  'computer science & engineering (iot)': 'Computer Science and Engineering (CS-IOT)',
  extc: 'Electronics and Telecommunication Engineering',
  'e&tc': 'Electronics and Telecommunication Engineering',
  etc: 'Electronics and Telecommunication Engineering',
  'electronics and telecommunication': 'Electronics and Telecommunication Engineering',
  'electronics and telecommunication engineering': 'Electronics and Telecommunication Engineering',
  desh: 'Engineering Sciences & Humanities (DESH)',
  'first year engineering': 'Engineering Sciences & Humanities (DESH)',
  'engineering sciences & humanities': 'Engineering Sciences & Humanities (DESH)',
  'engineering sciences & humanities (desh)': 'Engineering Sciences & Humanities (DESH)',
};

// Never classify bare 'desh' as Diploma-only because DESH Group covers both Diploma (5) & Degree (6) branches.
const DIPLOMA_ONLY_BRANCH_KEYS = new Set(['if', 'it', 'information technology', 'dip-desh']);
const DEGREE_ONLY_BRANCH_KEYS = new Set([
  'cs-iot',
  'cse-iot',
  'cs iot',
  'cse (iot)',
  'extc',
  'e&tc',
  'etc',
  'electronics and telecommunication',
  'electronics and telecommunication engineering',
]);

export function escapeReportHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatReportDate(input?: Date | string | null): string {
  if (typeof input === 'string' && input.trim()) {
    const trimmed = input.trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
    if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
    return trimmed;
  }
  const d = input instanceof Date ? input : new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function getCurrentAcademicSession(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const startYear = month >= 6 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endShort}`;
}

export function parseSemesterNumber(semester?: string | number | null): number | null {
  if (semester === null || semester === undefined) return null;
  const raw = String(semester).trim();
  if (!raw || raw.toUpperCase() === 'ALL') return null;
  const match = /(\d+)/.exec(raw);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return num >= 1 && num <= 8 ? num : null;
}

export function getSemesterParity(semNum: number | null): 'ODD' | 'EVEN' | null {
  if (semNum === null) return null;
  return semNum % 2 === 0 ? 'EVEN' : 'ODD';
}

function stripDepartmentDecorators(raw?: string | null): string {
  let cleaned = String(raw ?? '').trim();
  if (!cleaned) return '';
  cleaned = cleaned.replace(/^department\s+of\s+/i, '');
  cleaned = cleaned.replace(/\s*\((diploma|degree)\)\s*$/i, '');
  return cleaned.trim();
}

function normalizeBranchShortKey(raw?: string | null): string {
  return stripDepartmentDecorators(raw)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isAllLikeValue(raw?: string | null): boolean {
  const key = (raw ?? '').trim().toLowerCase();
  return (
    !key ||
    key === 'all' ||
    key === 'all branches' ||
    key === 'all departments' ||
    key === 'all levels' ||
    key === 'institute'
  );
}

/**
 * Resolves the canonical full Department Name from a branch identifier or code.
 */
export function resolveDepartmentDisplayName(
  branchOrDepartment?: string | null,
  _academicLevel?: AcademicLevel | 'ALL' | '' | null,
): string {
  const raw = (branchOrDepartment ?? '').trim();
  if (isAllLikeValue(raw)) return 'All Departments';

  const stripped = stripDepartmentDecorators(raw);
  const key = stripped.toLowerCase().replace(/\s+/g, ' ').trim();
  if (DEPARTMENT_DISPLAY_MAP[key]) {
    return DEPARTMENT_DISPLAY_MAP[key];
  }

  // Handle composite inputs like "Diploma Computer" or "Degree - AIML"
  const withoutLevelPrefix = key.replace(/^(diploma|degree)\s*[-–:|]?\s*/i, '').trim();
  if (DEPARTMENT_DISPLAY_MAP[withoutLevelPrefix]) {
    return DEPARTMENT_DISPLAY_MAP[withoutLevelPrefix];
  }

  return stripped || 'All Departments';
}

export function buildDepartmentHeading(
  branchOrDepartment: string | null | undefined,
  formatKind: ReportFormatKind,
): string {
  const core = resolveDepartmentDisplayName(branchOrDepartment, formatKind === 'INSTITUTE' ? 'ALL' : formatKind);
  if (core === 'All Departments') {
    if (formatKind === 'DIPLOMA') return 'All Diploma Departments';
    if (formatKind === 'DEGREE') return 'All Degree Departments';
    return 'All Departments';
  }

  const base = core.toLowerCase().startsWith('department ') ? core : `Department of ${core}`;
  if (formatKind === 'DIPLOMA' && !/\(diploma\)\s*$/i.test(base)) {
    return `${base} (Diploma)`;
  }
  return base;
}

/**
 * Determines which official reference format applies (DIPLOMA, DEGREE, or INSTITUTE)
 * strictly separating Diploma and Degree layouts.
 */
export function resolveReportFormatKind(opts: Pick<
  PdfReportOptions,
  'academicLevel' | 'branchId' | 'branches' | 'department' | 'branchName' | 'title' | 'subtitle' | 'semester' | 'academicYear'
>): { formatKind: ReportFormatKind; resolvedBranchName: string | null } {
  const matchedBranch = opts.branchId && opts.branches
    ? opts.branches.find((b) => b.id === opts.branchId)
    : undefined;

  const rawBranch = opts.department || opts.branchName || matchedBranch?.branch_name || null;
  const levelKey = typeof opts.academicLevel === 'string' ? opts.academicLevel.trim().toUpperCase() : '';

  if (levelKey === 'DIPLOMA') {
    return { formatKind: 'DIPLOMA', resolvedBranchName: rawBranch };
  }
  if (levelKey === 'DEGREE') {
    return { formatKind: 'DEGREE', resolvedBranchName: rawBranch };
  }

  if (matchedBranch?.academic_level === 'DIPLOMA' || matchedBranch?.academic_level === 'DEGREE') {
    return { formatKind: matchedBranch.academic_level, resolvedBranchName: rawBranch };
  }

  const branchKey = normalizeBranchShortKey(rawBranch);
  const rawJoined = `${rawBranch ?? ''} ${opts.title ?? ''} ${opts.subtitle ?? ''}`.toLowerCase();

  if (/\bdiploma\b/.test(rawJoined)) {
    return { formatKind: 'DIPLOMA', resolvedBranchName: rawBranch };
  }
  if (/\bdegree\b/.test(rawJoined)) {
    return { formatKind: 'DEGREE', resolvedBranchName: rawBranch };
  }

  const semNum = parseSemesterNumber(opts.semester);
  const yrKey = (opts.academicYear ?? '').trim().toLowerCase();
  if ((semNum !== null && semNum >= 7) || yrKey === 'final year') {
    return { formatKind: 'DEGREE', resolvedBranchName: rawBranch };
  }

  if (DIPLOMA_ONLY_BRANCH_KEYS.has(branchKey)) {
    return { formatKind: 'DIPLOMA', resolvedBranchName: rawBranch };
  }
  if (DEGREE_ONLY_BRANCH_KEYS.has(branchKey)) {
    return { formatKind: 'DEGREE', resolvedBranchName: rawBranch };
  }

  if (levelKey === 'ALL') {
    return { formatKind: 'INSTITUTE', resolvedBranchName: rawBranch };
  }

  // If a specific branch is present but level wasn't tagged, keep INSTITUTE unless explicitly scoped,
  // or check branch_name match in branches if single unique match exists.
  if (rawBranch && opts.branches && opts.branches.length > 0) {
    const matches = opts.branches.filter(
      (b) => normalizeBranchShortKey(b.branch_name) === branchKey && (b.academic_level === 'DIPLOMA' || b.academic_level === 'DEGREE'),
    );
    const levels = new Set(matches.map((m) => m.academic_level));
    if (levels.size === 1) {
      const only = Array.from(levels)[0] as AcademicLevel;
      return { formatKind: only, resolvedBranchName: rawBranch };
    }
  }

  return { formatKind: 'INSTITUTE', resolvedBranchName: rawBranch };
}

function resolveInstituteTitle(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed.toUpperCase() === 'E-INSTITUTE') {
    return DEFAULT_INSTITUTE_NAME;
  }
  return trimmed;
}

export function resolveReportMetadata(opts: PdfReportOptions): ResolvedReportMetadata {
  const { formatKind, resolvedBranchName } = resolveReportFormatKind(opts);
  const courseLabel =
    formatKind === 'DIPLOMA' ? 'Diploma' : formatKind === 'DEGREE' ? 'Degree' : 'Diploma & Degree';
  const instituteTitle = resolveInstituteTitle(opts.instituteName);
  const departmentCoreName = resolveDepartmentDisplayName(
    resolvedBranchName,
    formatKind === 'INSTITUTE' ? 'ALL' : formatKind,
  );
  const departmentHeading = buildDepartmentHeading(resolvedBranchName, formatKind);

  const rawYear = (opts.academicYear ?? '').trim();
  const isAllYear = !rawYear || rawYear.toUpperCase() === 'ALL';
  const sessionFallback = getCurrentAcademicSession();
  const looksLikeSession = /^\d{4}\s*-\s*\d{2,4}$/.test(rawYear);
  const academicSessionYear = looksLikeSession
    ? rawYear
    : isAllYear
    ? sessionFallback
    : `${sessionFallback} (${rawYear})`;

  const academicYearDisplay = isAllYear
    ? `All Years (${sessionFallback})`
    : rawYear;

  const semNum = parseSemesterNumber(opts.semester);
  const semParity = getSemesterParity(semNum);
  const rawSem = opts.semester === null || opts.semester === undefined ? '' : String(opts.semester).trim();
  const isAllSem = !rawSem || rawSem.toUpperCase() === 'ALL';

  const semesterDisplay = semNum !== null
    ? `${semParity} (Semester ${semNum})`
    : isAllSem
    ? 'ALL'
    : rawSem;

  const dateDisplay = formatReportDate(opts.dateLabel);
  const reportTitle = (opts.title || 'Academic Report').trim();

  const filterParts: string[] = [`Course: ${courseLabel}`];
  if (!isAllYear) filterParts.push(`Year: ${rawYear}`);
  if (!isAllSem) filterParts.push(semNum !== null ? `Semester: ${semNum}` : `Semester: ${rawSem}`);
  if (opts.className && opts.className.toUpperCase() !== 'ALL') {
    filterParts.push(`Class: ${opts.className.trim()}`);
  }
  if (opts.periodLabel && opts.periodLabel.trim()) {
    filterParts.push(`Period: ${opts.periodLabel.trim()}`);
  }
  const subTrim = opts.subtitle?.trim() || '';
  let filterSummaryLine: string;
  if (subTrim && /^(level|course)\s*:/i.test(subTrim)) {
    filterSummaryLine = subTrim;
  } else {
    if (subTrim && subTrim.toLowerCase() !== 'all' && subTrim.toLowerCase() !== 'all institute records') {
      const normalizedSub = subTrim.toLowerCase();
      const isRedundantSem = semNum !== null && (normalizedSub === `semester ${semNum}` || normalizedSub === `sem ${semNum}`);
      const isRedundantPeriod = opts.periodLabel && normalizedSub === opts.periodLabel.trim().toLowerCase();
      if (!isRedundantSem && !isRedundantPeriod) {
        filterParts.push(subTrim);
      }
    }
    filterSummaryLine = filterParts.join('  |  ');
  }

  const rowTotal = opts.rows.length;
  const scopeParts: string[] = [`Course Type: ${courseLabel}`];
  if (!isAllYear) scopeParts.push(`Academic Year ${rawYear}`);
  if (!isAllSem) scopeParts.push(semNum !== null ? `Semester ${semNum} (${semParity})` : `Semester ${rawSem}`);
  if (opts.className && opts.className.toUpperCase() !== 'ALL') scopeParts.push(`Class ${opts.className.trim()}`);
  if (opts.periodLabel && opts.periodLabel.trim()) scopeParts.push(`reporting period ${opts.periodLabel.trim()}`);

  const summaryParagraph = opts.summaryParagraph?.trim() ||
    `This official academic report presents the ${reportTitle} prepared for the ${departmentHeading} at ${instituteTitle}. Compiled under the ${scopeParts.join(', ')}, the statement summarizes ${rowTotal} verified record(s) generated on ${dateDisplay} directly from the E-INSTITUTE database for departmental review, academic monitoring, and institutional record keeping.`;

  return {
    formatKind,
    courseLabel,
    mantraLine: DEFAULT_MANTRA,
    trustLine: DEFAULT_TRUST,
    instituteTitle,
    branchShortName: stripDepartmentDecorators(resolvedBranchName) || 'All',
    departmentCoreName,
    departmentHeading,
    academicSessionYear,
    academicYearDisplay,
    semesterNumber: semNum,
    semesterParity: semParity ?? (isAllSem ? 'ALL' : null),
    semesterDisplay,
    dateDisplay,
    reportTitle,
    filterSummaryLine,
    summaryParagraph,
  };
}

let cachedAssetsPromise: Promise<ReportImageAssets> | null = null;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  if (typeof btoa === 'function') return btoa(binary);
  return '';
}

async function fetchAsDataUrl(url: string, mime: string): Promise<string | null> {
  if (typeof fetch !== 'function') return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 10_000) : null;
  try {
    const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const b64 = uint8ToBase64(new Uint8Array(buf));
    return `data:${mime};base64,${b64}`;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function loadReportImages(): Promise<ReportImageAssets> {
  if (typeof window === 'undefined') {
    return Promise.resolve({ diplomaSealDataUrl: null, degreeBannerDataUrl: null });
  }
  if (!cachedAssetsPromise) {
    cachedAssetsPromise = Promise.all([
      fetchAsDataUrl(REPORT_TEMPLATE_CONFIG.assets.diplomaSealUrl, 'image/png'),
      fetchAsDataUrl(REPORT_TEMPLATE_CONFIG.assets.degreeBannerUrl, 'image/jpeg'),
    ]).then(([diplomaSealDataUrl, degreeBannerDataUrl]) => {
      if (!diplomaSealDataUrl && !degreeBannerDataUrl) {
        // Avoid permanently caching transient offline failures for the entire session.
        cachedAssetsPromise = null;
      }
      return { diplomaSealDataUrl, degreeBannerDataUrl };
    });
  }
  return cachedAssetsPromise;
}

export function getReportColumnAlignment(
  colName: string,
  rowSample: (string | number)[][],
  colIdx: number,
): 'left' | 'center' | 'right' {
  const lower = colName.trim().toLowerCase();
  if (
    lower === '#' ||
    lower === 'sr' ||
    lower === 'sr.' ||
    lower === 'sr.no' ||
    lower === 'sr. no.' ||
    lower === 'sr no' ||
    lower === 's.no' ||
    lower === 'roll' ||
    lower === 'roll no' ||
    lower === 'roll no.' ||
    lower === 'sem' ||
    lower === 'semester' ||
    lower === 'year' ||
    lower === 'class' ||
    lower === 'status' ||
    lower === 'level' ||
    lower === 'course'
  ) {
    return 'center';
  }
  if (
    lower.includes('%') ||
    lower.includes('percent') ||
    lower.includes('count') ||
    lower.includes('total') ||
    lower.includes('conducted') ||
    lower.includes('present') ||
    lower.includes('absent') ||
    lower.includes('attended') ||
    lower.includes('marks') ||
    lower.includes('hours') ||
    lower.includes('working')
  ) {
    return 'center';
  }
  const sampleVal = rowSample[0]?.[colIdx];
  if (typeof sampleVal === 'number') return 'center';
  return 'left';
}

function buildLetterheadHtml(
  meta: ResolvedReportMetadata,
  assets: ReportImageAssets,
  forWord: boolean,
  landscape = false,
): string {
  const { typography, colors, institute, assets: assetCfg } = REPORT_TEMPLATE_CONFIG;
  const addrHtml = institute.addressLine.trim()
    ? `<div style="font-size:9pt;color:${colors.mutedText};margin-top:1pt;">${escapeReportHtml(institute.addressLine.trim())}</div>`
    : '';

  if (meta.formatKind === 'DIPLOMA') {
    const sealHtml = assets.diplomaSealDataUrl
      ? `<img src="${assets.diplomaSealDataUrl}" alt="AMRIT Seal" width="76" height="76" style="width:${forWord ? '56pt' : '20mm'};height:${forWord ? '56pt' : '20mm'};object-fit:contain;display:block;margin:0 auto;" />`
      : `<div style="font-size:9pt;font-weight:bold;text-align:center;">AMRIT</div>`;

    return `
      <table style="width:100%;border-collapse:collapse;border:1pt solid ${colors.border};font-family:${typography.htmlFontFamily};margin-bottom:${forWord ? '6pt' : '3mm'};">
        <tr>
          <td style="width:16%;border-top:1pt solid ${colors.border};border-bottom:1pt solid ${colors.border};border-left:1pt solid ${colors.border};border-right:none;padding:4pt 6pt;text-align:center;vertical-align:middle;">
            ${sealHtml}
          </td>
          <td style="width:84%;border-top:1pt solid ${colors.border};border-bottom:1pt solid ${colors.border};border-right:1pt solid ${colors.border};border-left:none;padding:5pt 8pt;text-align:center;vertical-align:middle;line-height:1.3;">
            <div style="font-size:10.5pt;color:${colors.text};">${escapeReportHtml(meta.mantraLine)}</div>
            <div style="font-size:10.5pt;color:${colors.text};">${escapeReportHtml(meta.trustLine)}</div>
            <div style="font-size:13pt;font-weight:bold;color:${colors.text};">${escapeReportHtml(meta.instituteTitle)}</div>
            <div style="font-size:11pt;font-weight:bold;color:${colors.text};">${escapeReportHtml(meta.departmentHeading)}</div>
            ${addrHtml}
          </td>
        </tr>
      </table>`;
  }

  if (assets.degreeBannerDataUrl) {
    const wordWidthMm = landscape ? 245 : 174;
    const wordHeightMm = Math.round((wordWidthMm / assetCfg.degreeBannerAspectRatio) * 10) / 10;
    const imgStyle = forWord
      ? `width:${wordWidthMm}mm;height:${wordHeightMm}mm;display:block;margin:0 auto;`
      : `width:100%;max-width:100%;height:auto;display:block;margin:0 auto;`;
    return `
      <div style="width:100%;text-align:center;margin-bottom:${forWord ? '6pt' : '3mm'};">
        <img src="${assets.degreeBannerDataUrl}" alt="AMRIT Letterhead Banner" width="${forWord ? Math.round(wordWidthMm * 3.78) : 660}" height="${forWord ? Math.round(wordHeightMm * 3.78) : 133}" style="${imgStyle}" />
        ${addrHtml}
      </div>`;
  }

  return `
    <div style="width:100%;border-bottom:1.5pt solid ${colors.border};padding-bottom:6pt;margin-bottom:${forWord ? '6pt' : '3mm'};text-align:center;font-family:${typography.htmlFontFamily};">
      <div style="font-size:10pt;color:${colors.text};">${escapeReportHtml(meta.mantraLine)} &middot; ${escapeReportHtml(meta.trustLine)}</div>
      <div style="font-size:14pt;font-weight:bold;color:${colors.text};">${escapeReportHtml(meta.instituteTitle)}</div>
      <div style="font-size:11pt;font-weight:bold;color:${colors.text};">${escapeReportHtml(meta.departmentHeading)}</div>
      ${addrHtml}
    </div>`;
}

function buildMetadataAndTitleHtml(meta: ResolvedReportMetadata): string {
  const { typography, colors } = REPORT_TEMPLATE_CONFIG;
  if (meta.formatKind === 'DIPLOMA') {
    return `
      <table style="width:100%;border-collapse:collapse;border:none;font-family:${typography.htmlFontFamily};margin:4pt 0 6pt 0;">
        <tr>
          <td style="border:none;padding:2pt 0;font-size:${typography.metadataPt}pt;text-align:left;width:42%;vertical-align:baseline;color:${colors.text};">
            <strong>Academic Year:</strong> ${escapeReportHtml(meta.academicSessionYear)}
          </td>
          <td style="border:none;padding:2pt 0;font-size:${typography.metadataPt}pt;text-align:center;width:32%;vertical-align:baseline;color:${colors.text};">
            <strong>SEM:</strong> ${escapeReportHtml(meta.semesterDisplay)}
          </td>
          <td style="border:none;padding:2pt 0;font-size:${typography.metadataPt}pt;text-align:right;width:26%;vertical-align:baseline;color:${colors.text};">
            <strong>Date: -</strong> ${escapeReportHtml(meta.dateDisplay)}
          </td>
        </tr>
      </table>
      <div style="text-align:center;font-family:${typography.htmlFontFamily};font-size:${typography.titlePt}pt;font-weight:bold;color:${colors.text};margin:8pt 0 6pt 0;text-transform:uppercase;">
        TITLE : - ${escapeReportHtml(meta.reportTitle)}
      </div>
      ${
        meta.filterSummaryLine
          ? `<div style="text-align:center;font-family:${typography.htmlFontFamily};font-size:${typography.filterPt}pt;color:${colors.filterText};margin:0 0 8pt 0;">${escapeReportHtml(meta.filterSummaryLine)}</div>`
          : ''
      }`;
  }

  return `
    <table style="width:100%;border-collapse:collapse;border:none;font-family:${typography.htmlFontFamily};margin:4pt 0 4pt 0;">
      <tr>
        <td style="border:none;padding:2pt 0;font-size:${typography.metadataPt}pt;font-weight:bold;text-align:left;width:72%;vertical-align:baseline;color:${colors.text};">
          DEPARTMENT : - ${escapeReportHtml(meta.departmentHeading)}
        </td>
        <td style="border:none;padding:2pt 0;font-size:${typography.metadataPt}pt;font-weight:bold;text-align:right;width:28%;vertical-align:baseline;color:${colors.text};">
          DATE:- ${escapeReportHtml(meta.dateDisplay)}
        </td>
      </tr>
    </table>
    <div style="text-align:center;font-family:${typography.htmlFontFamily};font-size:${typography.titlePt}pt;font-weight:bold;color:${colors.text};margin:8pt 0 6pt 0;text-transform:uppercase;">
      TITLE:- ${escapeReportHtml(meta.reportTitle)}
    </div>
    ${
      meta.filterSummaryLine
        ? `<div style="text-align:center;font-family:${typography.htmlFontFamily};font-size:${typography.filterPt}pt;color:${colors.filterText};margin:0 0 8pt 0;">${escapeReportHtml(meta.filterSummaryLine)}</div>`
        : ''
    }`;
}

export function buildHtmlDataTable(opts: PdfReportOptions): string {
  const { typography, colors } = REPORT_TEMPLATE_CONFIG;
  const headerCells = opts.columns
    .map((col, idx) => {
      const align = getReportColumnAlignment(col, opts.rows, idx);
      return `<th style="border:1pt solid ${colors.border};background-color:${colors.tableHeaderBg};color:${colors.text};font-family:${typography.htmlFontFamily};font-size:${typography.tableHeaderPt}pt;font-weight:bold;padding:5pt 6pt;text-align:${align};vertical-align:middle;">${escapeReportHtml(col)}</th>`;
    })
    .join('');

  const bodyRows = opts.rows.length > 0
    ? opts.rows
        .map((row, rowIdx) => {
          const bg = rowIdx % 2 === 1 ? colors.tableAltRowBg : '#ffffff';
          const cells = opts.columns
            .map((col, idx) => {
              const align = getReportColumnAlignment(col, opts.rows, idx);
              const val = row[idx] !== undefined && row[idx] !== null && String(row[idx]) !== '' ? String(row[idx]) : '-';
              return `<td style="border:1pt solid ${colors.border};background-color:${bg};color:${colors.text};font-family:${typography.htmlFontFamily};font-size:${typography.tableBodyPt}pt;padding:4.5pt 6pt;text-align:${align};vertical-align:top;word-wrap:break-word;">${escapeReportHtml(val)}</td>`;
            })
            .join('');
          return `<tr style="page-break-inside:avoid;break-inside:avoid;">${cells}</tr>`;
        })
        .join('')
    : `<tr><td colspan="${Math.max(1, opts.columns.length)}" style="border:1pt solid ${colors.border};padding:12pt;text-align:center;font-family:${typography.htmlFontFamily};font-size:${typography.tableHeaderPt}pt;color:${colors.mutedText};">No records available for the selected filters.</td></tr>`;

  return `
    <table class="einst-data-table" style="width:100%;border-collapse:collapse;border:1pt solid ${colors.border};font-family:${typography.htmlFontFamily};margin-top:4pt;">
      <thead style="display:table-header-group;">
        <tr>${headerCells}</tr>
      </thead>
      <tbody>
        ${bodyRows}
      </tbody>
    </table>`;
}

/**
 * Generates an interactive-free, print-ready HTML document body for browser print preview.
 * Uses an outer borderless frame table so the Diploma/Degree letterhead repeats on every printed page,
 * while keeping normal narrative paragraphs Times New Roman & justified.
 */
export function buildPrintReportHtml(
  opts: PdfReportOptions,
  assets: ReportImageAssets,
  customBodyHtml?: string,
): string {
  const { typography, colors } = REPORT_TEMPLATE_CONFIG;
  const meta = resolveReportMetadata(opts);
  const letterhead = buildLetterheadHtml(meta, assets, false);
  const metaAndTitle = buildMetadataAndTitleHtml(meta);
  const mainBody = customBodyHtml ?? buildHtmlDataTable(opts);

  return `
    <div class="einst-print-sheet" data-report-format="${meta.formatKind}" style="font-family:${typography.htmlFontFamily};color:${colors.text};background:#ffffff;">
      <table class="einst-sheet-frame" style="width:100%;border-collapse:collapse;border:none;">
        <thead class="einst-repeating-letterhead" style="display:table-header-group;">
          <tr>
            <td style="border:none;padding:0 0 2mm 0;">
              ${letterhead}
            </td>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="border:none;padding:0;">
              ${metaAndTitle}
              <p class="einst-justified-paragraph" style="font-family:${typography.htmlFontFamily};font-size:${typography.summaryPt}pt;line-height:1.5;text-align:justify;color:${colors.text};margin:4pt 0 10pt 0;">
                ${escapeReportHtml(meta.summaryParagraph)}
              </p>
              ${mainBody}
              <div class="einst-print-signoff" style="margin-top:16pt;padding-top:6pt;border-top:0.5pt solid ${colors.footerRule};display:flex;justify-content:space-between;font-family:${typography.htmlFontFamily};font-size:${typography.footerPt}pt;color:${colors.mutedText};">
                <span>${escapeReportHtml(meta.departmentHeading)} &middot; ${escapeReportHtml(meta.courseLabel)}</span>
                <span>Generated: ${escapeReportHtml(meta.dateDisplay)} &middot; Total Records: ${opts.rows.length}</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>`;
}

/**
 * Generates a standalone HTML report document reusing the exact centralized letterhead,
 * typography, metadata, justified summary, footer, and print rules.
 * Used by Activity Photo HTML reports and custom HTML template exports.
 */
export function buildCustomReportDocumentHtml(
  opts: PdfReportOptions,
  assets: ReportImageAssets,
  customBodyHtml: string,
): string {
  const { typography, colors, layout } = REPORT_TEMPLATE_CONFIG;
  const meta = resolveReportMetadata(opts);
  const isLandscape = shouldUseLandscape(opts);
  const sheetHtml = buildPrintReportHtml(opts, assets, customBodyHtml);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeReportHtml(meta.reportTitle)}</title>
  <style>
    @page { size: A4 ${isLandscape ? 'landscape' : 'portrait'}; margin: ${layout.printPageMarginCss}; }
    body, p, div, td, th, h1, h2, h3 {
      font-family: ${typography.htmlFontFamily};
      color: ${colors.text};
    }
    body { margin: 0; padding: 16px; background: #ffffff; }
    p { text-align: justify; line-height: 1.45; }
    .einst-data-table thead, .einst-repeating-letterhead { display: table-header-group; }
    .einst-data-table tr { page-break-inside: avoid; break-inside: avoid; }
    @media print {
      body { padding: 0; }
    }
  </style>
</head>
<body>
  ${sheetHtml}
</body>
</html>`;
}

/**
 * Generates a Microsoft Word (.doc) compatible HTML document modeled on the reference
 * Diploma / Degree DOCX specifications, complete with running header letterhead,
 * Word page numbering footer, Times New Roman typography, and justified body paragraphs.
 */
export function buildWordReportHtml(opts: PdfReportOptions, assets: ReportImageAssets): string {
  const { typography, colors, layout } = REPORT_TEMPLATE_CONFIG;
  const meta = resolveReportMetadata(opts);
  const landscape = shouldUseLandscape(opts);
  const letterhead = buildLetterheadHtml(meta, assets, true, landscape);
  const metaAndTitle = buildMetadataAndTitleHtml(meta);
  const tableHtml = buildHtmlDataTable(opts);
  const pageSizeCss = landscape ? '297mm 210mm' : '210mm 297mm';
  const marginCss = meta.formatKind === 'DIPLOMA' ? layout.wordDiplomaMarginCss : layout.wordDegreeMarginCss;

  return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8" />
  <title>${escapeReportHtml(meta.reportTitle)}</title>
  <!--[if gte mso 9]>
  <xml>
    <w:WordDocument>
      <w:View>Print</w:View>
      <w:Zoom>100</w:Zoom>
      <w:DoNotOptimizeForBrowser/>
    </w:WordDocument>
  </xml>
  <![endif]-->
  <style>
    @page WordSection1 {
      size: ${pageSizeCss};
      margin: ${marginCss};
      mso-header-margin: 8mm;
      mso-footer-margin: 8mm;
      mso-header: h1;
      mso-footer: f1;
    }
    div.WordSection1 { page: WordSection1; }
    body, p, div, td, th {
      font-family: ${typography.htmlFontFamily};
      color: ${colors.text};
    }
    p.report-summary {
      font-family: ${typography.htmlFontFamily};
      font-size: ${typography.summaryPt}pt;
      line-height: 1.45;
      text-align: justify;
      margin: 6pt 0 10pt 0;
    }
    table.einst-data-table thead { display: table-header-group; }
    table.einst-data-table tr { page-break-inside: avoid; }
    table#hrdftrtbl { margin: 0in 0in 0in 900in; width: 1px; height: 1px; overflow: hidden; }
  </style>
</head>
<body lang="EN-IN" style="font-family:${typography.htmlFontFamily};color:${colors.text};">
  <div class="WordSection1" data-report-format="${meta.formatKind}">
    ${metaAndTitle}
    <p class="report-summary" align="justify" style="font-family:${typography.htmlFontFamily};font-size:${typography.summaryPt}pt;line-height:1.45;text-align:justify;margin:6pt 0 10pt 0;">
      ${escapeReportHtml(meta.summaryParagraph)}
    </p>
    ${tableHtml}
    <table id="hrdftrtbl" border="0" cellspacing="0" cellpadding="0">
      <tr>
        <td>
          <div style="mso-element:header" id="h1">
            ${letterhead}
          </div>
        </td>
        <td>
          <div style="mso-element:footer" id="f1">
            <table style="width:100%;border-collapse:collapse;border-top:0.5pt solid ${colors.footerRule};font-family:${typography.htmlFontFamily};font-size:${typography.footerPt}pt;color:${colors.mutedText};">
              <tr>
                <td style="border:none;padding-top:3pt;text-align:left;">
                  ${escapeReportHtml(meta.departmentHeading)} &middot; ${escapeReportHtml(meta.courseLabel)}
                </td>
                <td style="border:none;padding-top:3pt;text-align:right;">
                  Page <span style="mso-field-code:' PAGE '">1</span> of <span style="mso-field-code:' NUMPAGES '">1</span>
                </td>
              </tr>
            </table>
          </div>
        </td>
      </tr>
    </table>
  </div>
</body>
</html>`;
}
