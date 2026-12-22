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

const DEFAULT_INSTITUTE_NAME = 'Atma Malik Institute of Technology & Research (AMRIT)';
const DEFAULT_MANTRA = '!! Sabka Malik Atma !!';
const DEFAULT_TRUST = "Vishwatmak Jangli Maharaj Ashram Trust's";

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

const DIPLOMA_ONLY_BRANCH_KEYS = new Set(['if', 'it', 'information technology', 'desh']);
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
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const b64 = uint8ToBase64(new Uint8Array(buf));
    return `data:${mime};base64,${b64}`;
  } catch {
    return null;
  }
}

export function loadReportImages(): Promise<ReportImageAssets> {
  if (typeof window === 'undefined') {
    return Promise.resolve({ diplomaSealDataUrl: null, degreeBannerDataUrl: null });
  }
  if (!cachedAssetsPromise) {
    cachedAssetsPromise = Promise.all([
      fetchAsDataUrl('/reports/amrit-seal.png', 'image/png'),
      fetchAsDataUrl('/reports/amrit-degree-banner.jpg', 'image/jpeg'),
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
  if (meta.formatKind === 'DIPLOMA') {
    const sealHtml = assets.diplomaSealDataUrl
      ? `<img src="${assets.diplomaSealDataUrl}" alt="AMRIT Seal" width="76" height="76" style="width:${forWord ? '56pt' : '20mm'};height:${forWord ? '56pt' : '20mm'};object-fit:contain;display:block;margin:0 auto;" />`
      : `<div style="font-size:9pt;font-weight:bold;text-align:center;">AMRIT</div>`;

    return `
      <table style="width:100%;border-collapse:collapse;border:1pt solid #000000;font-family:'Times New Roman',Times,serif;margin-bottom:${forWord ? '6pt' : '3mm'};">
        <tr>
          <td style="width:16%;border-top:1pt solid #000000;border-bottom:1pt solid #000000;border-left:1pt solid #000000;border-right:none;padding:4pt 6pt;text-align:center;vertical-align:middle;">
            ${sealHtml}
          </td>
          <td style="width:84%;border-top:1pt solid #000000;border-bottom:1pt solid #000000;border-right:1pt solid #000000;border-left:none;padding:5pt 8pt;text-align:center;vertical-align:middle;line-height:1.3;">
            <div style="font-size:10.5pt;color:#000000;">${escapeReportHtml(meta.mantraLine)}</div>
            <div style="font-size:10.5pt;color:#000000;">${escapeReportHtml(meta.trustLine)}</div>
            <div style="font-size:13pt;font-weight:bold;color:#000000;">${escapeReportHtml(meta.instituteTitle)}</div>
            <div style="font-size:11pt;font-weight:bold;color:#000000;">${escapeReportHtml(meta.departmentHeading)}</div>
          </td>
        </tr>
      </table>`;
  }

  if (assets.degreeBannerDataUrl) {
    const wordWidthMm = landscape ? 245 : 174;
    const wordHeightMm = Math.round((wordWidthMm / (1264 / 255)) * 10) / 10;
    const imgStyle = forWord
      ? `width:${wordWidthMm}mm;height:${wordHeightMm}mm;display:block;margin:0 auto;`
      : `width:100%;max-width:100%;height:auto;display:block;margin:0 auto;`;
    return `
      <div style="width:100%;text-align:center;margin-bottom:${forWord ? '6pt' : '3mm'};">
        <img src="${assets.degreeBannerDataUrl}" alt="AMRIT Letterhead Banner" width="${forWord ? Math.round(wordWidthMm * 3.78) : 660}" height="${forWord ? Math.round(wordHeightMm * 3.78) : 133}" style="${imgStyle}" />
      </div>`;
  }

  return `
    <div style="width:100%;border-bottom:1.5pt solid #000000;padding-bottom:6pt;margin-bottom:${forWord ? '6pt' : '3mm'};text-align:center;font-family:'Times New Roman',Times,serif;">
      <div style="font-size:10pt;color:#000000;">${escapeReportHtml(meta.mantraLine)} &middot; ${escapeReportHtml(meta.trustLine)}</div>
      <div style="font-size:14pt;font-weight:bold;color:#000000;">${escapeReportHtml(meta.instituteTitle)}</div>
      <div style="font-size:11pt;font-weight:bold;color:#000000;">${escapeReportHtml(meta.departmentHeading)}</div>
    </div>`;
}

function buildMetadataAndTitleHtml(meta: ResolvedReportMetadata): string {
  if (meta.formatKind === 'DIPLOMA') {
    return `
      <table style="width:100%;border-collapse:collapse;border:none;font-family:'Times New Roman',Times,serif;margin:4pt 0 6pt 0;">
        <tr>
          <td style="border:none;padding:2pt 0;font-size:12pt;text-align:left;width:42%;vertical-align:baseline;color:#000000;">
            <strong>Academic Year:</strong> ${escapeReportHtml(meta.academicSessionYear)}
          </td>
          <td style="border:none;padding:2pt 0;font-size:12pt;text-align:center;width:32%;vertical-align:baseline;color:#000000;">
            <strong>SEM:</strong> ${escapeReportHtml(meta.semesterDisplay)}
          </td>
          <td style="border:none;padding:2pt 0;font-size:12pt;text-align:right;width:26%;vertical-align:baseline;color:#000000;">
            <strong>Date: -</strong> ${escapeReportHtml(meta.dateDisplay)}
          </td>
        </tr>
      </table>
      <div style="text-align:center;font-family:'Times New Roman',Times,serif;font-size:12pt;font-weight:bold;color:#000000;margin:8pt 0 6pt 0;text-transform:uppercase;">
        TITLE : - ${escapeReportHtml(meta.reportTitle)}
      </div>
      ${
        meta.filterSummaryLine
          ? `<div style="text-align:center;font-family:'Times New Roman',Times,serif;font-size:10pt;color:#222222;margin:0 0 8pt 0;">${escapeReportHtml(meta.filterSummaryLine)}</div>`
          : ''
      }`;
  }

  return `
    <table style="width:100%;border-collapse:collapse;border:none;font-family:'Times New Roman',Times,serif;margin:4pt 0 4pt 0;">
      <tr>
        <td style="border:none;padding:2pt 0;font-size:12pt;font-weight:bold;text-align:left;width:72%;vertical-align:baseline;color:#000000;">
          DEPARTMENT : - ${escapeReportHtml(meta.departmentHeading)}
        </td>
        <td style="border:none;padding:2pt 0;font-size:12pt;font-weight:bold;text-align:right;width:28%;vertical-align:baseline;color:#000000;">
          DATE:- ${escapeReportHtml(meta.dateDisplay)}
        </td>
      </tr>
    </table>
    <div style="text-align:center;font-family:'Times New Roman',Times,serif;font-size:12pt;font-weight:bold;color:#000000;margin:8pt 0 6pt 0;text-transform:uppercase;">
      TITLE:- ${escapeReportHtml(meta.reportTitle)}
    </div>
    ${
      meta.filterSummaryLine
        ? `<div style="text-align:center;font-family:'Times New Roman',Times,serif;font-size:10pt;color:#222222;margin:0 0 8pt 0;">${escapeReportHtml(meta.filterSummaryLine)}</div>`
        : ''
    }`;
}

function buildDataTableHtml(opts: PdfReportOptions): string {
  const headerCells = opts.columns
    .map((col, idx) => {
      const align = getReportColumnAlignment(col, opts.rows, idx);
      return `<th style="border:1pt solid #000000;background-color:#f1f5f9;color:#000000;font-family:'Times New Roman',Times,serif;font-size:10pt;font-weight:bold;padding:5pt 6pt;text-align:${align};vertical-align:middle;">${escapeReportHtml(col)}</th>`;
    })
    .join('');

  const bodyRows = opts.rows.length > 0
    ? opts.rows
        .map((row, rowIdx) => {
          const bg = rowIdx % 2 === 1 ? '#fafafa' : '#ffffff';
          const cells = opts.columns
            .map((col, idx) => {
              const align = getReportColumnAlignment(col, opts.rows, idx);
              const val = row[idx] !== undefined && row[idx] !== null && String(row[idx]) !== '' ? String(row[idx]) : '-';
              return `<td style="border:1pt solid #000000;background-color:${bg};color:#000000;font-family:'Times New Roman',Times,serif;font-size:9.5pt;padding:4.5pt 6pt;text-align:${align};vertical-align:top;word-wrap:break-word;">${escapeReportHtml(val)}</td>`;
            })
            .join('');
          return `<tr style="page-break-inside:avoid;break-inside:avoid;">${cells}</tr>`;
        })
        .join('')
    : `<tr><td colspan="${Math.max(1, opts.columns.length)}" style="border:1pt solid #000000;padding:12pt;text-align:center;font-family:'Times New Roman',Times,serif;font-size:10pt;color:#444444;">No records available for the selected filters.</td></tr>`;

  return `
    <table class="einst-data-table" style="width:100%;border-collapse:collapse;border:1pt solid #000000;font-family:'Times New Roman',Times,serif;margin-top:4pt;">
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
export function buildPrintReportHtml(opts: PdfReportOptions, assets: ReportImageAssets): string {
  const meta = resolveReportMetadata(opts);
  const letterhead = buildLetterheadHtml(meta, assets, false);
  const metaAndTitle = buildMetadataAndTitleHtml(meta);
  const tableHtml = buildDataTableHtml(opts);

  return `
    <div class="einst-print-sheet" data-report-format="${meta.formatKind}" style="font-family:'Times New Roman',Times,serif;color:#000000;background:#ffffff;">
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
              <p class="einst-justified-paragraph" style="font-family:'Times New Roman',Times,serif;font-size:11pt;line-height:1.5;text-align:justify;color:#000000;margin:4pt 0 10pt 0;">
                ${escapeReportHtml(meta.summaryParagraph)}
              </p>
              ${tableHtml}
              <div class="einst-print-signoff" style="margin-top:16pt;padding-top:6pt;border-top:0.5pt solid #cbd5e1;display:flex;justify-content:space-between;font-family:'Times New Roman',Times,serif;font-size:9pt;color:#333333;">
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
 * Generates a Microsoft Word (.doc) compatible HTML document modeled on the reference
 * Diploma / Degree DOCX specifications, complete with running header letterhead,
 * Word page numbering footer, Times New Roman typography, and justified body paragraphs.
 */
export function buildWordReportHtml(opts: PdfReportOptions, assets: ReportImageAssets): string {
  const meta = resolveReportMetadata(opts);
  const landscape = opts.orientation === 'landscape' || (opts.orientation !== 'portrait' && opts.columns.length > 7);
  const letterhead = buildLetterheadHtml(meta, assets, true, landscape);
  const metaAndTitle = buildMetadataAndTitleHtml(meta);
  const tableHtml = buildDataTableHtml(opts);
  const pageSizeCss = landscape ? '297mm 210mm' : '210mm 297mm';
  const marginCss = meta.formatKind === 'DIPLOMA' ? '36mm 14mm 18mm 14mm' : '38mm 18mm 20mm 18mm';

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
      font-family: "Times New Roman", Times, serif;
      color: #000000;
    }
    p.report-summary {
      font-family: "Times New Roman", Times, serif;
      font-size: 11pt;
      line-height: 1.45;
      text-align: justify;
      margin: 6pt 0 10pt 0;
    }
    table.einst-data-table thead { display: table-header-group; }
    table.einst-data-table tr { page-break-inside: avoid; }
    table#hrdftrtbl { margin: 0in 0in 0in 900in; width: 1px; height: 1px; overflow: hidden; }
  </style>
</head>
<body lang="EN-IN" style="font-family:'Times New Roman',Times,serif;color:#000000;">
  <div class="WordSection1" data-report-format="${meta.formatKind}">
    ${metaAndTitle}
    <p class="report-summary" align="justify" style="font-family:'Times New Roman',Times,serif;font-size:11pt;line-height:1.45;text-align:justify;margin:6pt 0 10pt 0;">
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
            <table style="width:100%;border-collapse:collapse;border-top:0.5pt solid #999999;font-family:'Times New Roman',Times,serif;font-size:9pt;color:#333333;">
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
