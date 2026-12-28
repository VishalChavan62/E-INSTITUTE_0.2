// src/lib/semesterHelpers.ts
import { supabase } from './supabaseClient';
import { sanitizeErrorMessage } from './security';
import { createTimedResource } from './referenceCache';
import {
  AcademicLevel,
  isMissingColumnError,
  isMissingRelationError,
  PostgrestErrorLike,
} from './adminHelpers';

export type AcademicYearCode = 'FY' | 'SY' | 'TY' | 'Final Year';

export const ACADEMIC_YEAR_LABELS: Record<AcademicYearCode, string> = {
  FY: 'FY (First Year)',
  SY: 'SY (Second Year)',
  TY: 'TY (Third Year)',
  'Final Year': 'Final Year',
};

const ACADEMIC_YEAR_SORT_ORDER: Record<AcademicYearCode, number> = {
  FY: 1,
  SY: 2,
  TY: 3,
  'Final Year': 4,
};

export interface SemesterRow {
  id: string;
  semester_number: number;
  semester_code: string;
  display_name: string;
  academic_year: AcademicYearCode;
  academic_levels?: AcademicLevel[];
  status: 'ACTIVE' | 'INACTIVE';
  sort_order?: number;
}

export interface SemesterValidationResult {
  valid: boolean;
  value: string | null;
  semesterId: string | null;
  academicYear?: AcademicYearCode | null;
  error?: string;
}

export interface YearSemesterValidationResult {
  valid: boolean;
  year: AcademicYearCode | null;
  semester: string | null;
  semesterId: string | null;
  error?: string;
}

export type CourseFilterLevel = AcademicLevel | 'ALL' | '' | null | undefined;

function isMissingAcademicYearColumnError(err: PostgrestErrorLike | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code ?? '').toUpperCase();
  const msg = String(err.message ?? '').toLowerCase();
  return code === '42703' || (msg.includes('academic_year') && msg.includes('does not exist'));
}

export function getExpectedAcademicYearForSemNumber(num: number): AcademicYearCode | null {
  if (num === 1 || num === 2) return 'FY';
  if (num === 3 || num === 4) return 'SY';
  if (num === 5 || num === 6) return 'TY';
  if (num === 7 || num === 8) return 'Final Year';
  return null;
}

function getDefaultLevelsForSemNumber(num: number): AcademicLevel[] {
  return num >= 7 ? ['DEGREE'] : ['DIPLOMA', 'DEGREE'];
}

function normalizeAcademicLevelsArray(raw: unknown, semNum: number): AcademicLevel[] {
  if (Array.isArray(raw)) {
    const parsed = raw
      .map((item) => String(item).trim().toUpperCase())
      .filter((item): item is AcademicLevel => item === 'DIPLOMA' || item === 'DEGREE');
    if (parsed.length > 0) return parsed;
  }
  return getDefaultLevelsForSemNumber(semNum);
}

const semestersCache = createTimedResource<{
  data: SemesterRow[];
  migrationPending: boolean;
  courseMigrationPending: boolean;
  error: string | null;
}>(10 * 60 * 1000);

export function invalidateSemestersCache(): void {
  semestersCache.invalidate();
}

/**
 * Fetches active master semesters from Supabase (`public.semesters`):
 * - Diploma: Semester 1..6 (FY, SY, TY)
 * - Degree:  Semester 1..8 (FY, SY, TY, Final Year)
 * Degrades gracefully when 028 has not yet been applied without fabricating rows.
 */
export async function fetchSemestersSafe(forceRefresh = false): Promise<{
  data: SemesterRow[];
  migrationPending: boolean;
  courseMigrationPending: boolean;
  error: string | null;
}> {
  return semestersCache.get(
    async () => {
      let missingLevelsCol = false;
      let res: { data: any[] | null; error: PostgrestErrorLike | null } = await supabase
        .from('semesters')
        .select('id,semester_number,semester_code,display_name,academic_year,academic_levels,status,sort_order')
        .eq('status', 'ACTIVE')
        .order('semester_number', { ascending: true });

      if (res.error && isMissingColumnError(res.error as PostgrestErrorLike)) {
        missingLevelsCol = String(res.error.message ?? '').toLowerCase().includes('academic_levels');
        res = await supabase
          .from('semesters')
          .select('id,semester_number,semester_code,display_name,academic_year,status,sort_order')
          .eq('status', 'ACTIVE')
          .order('semester_number', { ascending: true });
      }

      if (
        isMissingRelationError(res.error as PostgrestErrorLike | null) ||
        isMissingAcademicYearColumnError(res.error as PostgrestErrorLike | null)
      ) {
        return {
          data: [],
          migrationPending: true,
          courseMigrationPending: true,
          error: null,
        };
      }

      if (res.error) {
        return {
          data: [],
          migrationPending: false,
          courseMigrationPending: false,
          error: sanitizeErrorMessage(res.error, 'Unable to load semesters master list.'),
        };
      }

      const rows = ((res.data as any[]) ?? [])
        .map((r): SemesterRow | null => {
          const num = Number(r.semester_number);
          const yr =
            normalizeAcademicYear(r.academic_year) ??
            getExpectedAcademicYearForSemNumber(num);
          if (!yr || !Number.isInteger(num) || num < 1 || num > 8) return null;
          return {
            id: String(r.id),
            semester_number: num,
            semester_code: String(r.semester_code),
            display_name: String(r.display_name),
            academic_year: yr,
            academic_levels: normalizeAcademicLevelsArray(r.academic_levels, num),
            status: r.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
            sort_order: typeof r.sort_order === 'number' ? r.sort_order : num,
          };
        })
        .filter((r): r is SemesterRow => r !== null)
        .sort((a, b) => a.semester_number - b.semester_number);

      const hasSem7 = rows.some((r) => r.semester_number === 7);
      const hasSem8 = rows.some((r) => r.semester_number === 8);

      return {
        data: rows,
        migrationPending: false,
        courseMigrationPending: missingLevelsCol || !hasSem7 || !hasSem8,
        error: null,
      };
    },
    {
      force: forceRefresh,
      swr: true,
      shouldCache: (val) => !val.error && !val.migrationPending && !val.courseMigrationPending,
    }
  );
}

/**
 * Normalizes valid academic year inputs ('FY', 'First Year', 'SY', 'TY',
 * 'Final Year', 'Fourth Year', '4th Year', 'BE', 'LY') to canonical code.
 */
export function normalizeAcademicYear(raw: unknown): AcademicYearCode | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim().toLowerCase().replace(/[\s_.-]+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned === 'fy' || cleaned === 'first year' || cleaned === '1st year' || cleaned === '1st yr' || cleaned === 'first') {
    return 'FY';
  }
  if (cleaned === 'sy' || cleaned === 'second year' || cleaned === '2nd year' || cleaned === '2nd yr' || cleaned === 'second') {
    return 'SY';
  }
  if (cleaned === 'ty' || cleaned === 'third year' || cleaned === '3rd year' || cleaned === '3rd yr' || cleaned === 'third') {
    return 'TY';
  }
  if (
    cleaned === 'final year' ||
    cleaned === 'final' ||
    cleaned === 'final yr' ||
    cleaned === 'fourth year' ||
    cleaned === '4th year' ||
    cleaned === '4th yr' ||
    cleaned === 'fourth' ||
    cleaned === 'be' ||
    cleaned === 'b e' ||
    cleaned === 'ly' ||
    cleaned === 'last year'
  ) {
    return 'Final Year';
  }
  return null;
}

/** Formats stored academic years cleanly ('FY' -> 'FY (First Year)' or 'FY'; 'Final Year' -> 'Final Year'). */
export function formatAcademicYearLabel(
  raw?: string | null,
  variant: 'full' | 'short' = 'full'
): string {
  if (raw === null || raw === undefined) return '—';
  const trimmed = String(raw).trim();
  if (!trimmed) return '—';
  const norm = normalizeAcademicYear(trimmed);
  if (norm) {
    return variant === 'short' ? norm : ACADEMIC_YEAR_LABELS[norm];
  }
  return trimmed;
}

/** Numeric sort key for academic years (FY -> 1, SY -> 2, TY -> 3, Final Year -> 4, legacy -> 99). */
export function getAcademicYearSortKey(raw?: string | null): number {
  const norm = normalizeAcademicYear(raw);
  return norm ? ACADEMIC_YEAR_SORT_ORDER[norm] : 99;
}

/** Checks whether a Course Type allows the given Academic Year (`Final Year` is Degree-only). */
export function isYearValidForCourse(
  rawYear: unknown,
  academicLevel?: CourseFilterLevel
): boolean {
  const normYear = normalizeAcademicYear(rawYear);
  if (!normYear) return false;
  if (academicLevel === 'DIPLOMA' && normYear === 'Final Year') return false;
  return true;
}

/** Checks whether a semester is valid for the given Course Type (`DIPLOMA`: 1..6, `DEGREE`: 1..8). */
export function isSemesterValidForCourse(
  rawSemester: unknown,
  academicLevel?: CourseFilterLevel,
  masterSemesters: SemesterRow[] = []
): boolean {
  const normSem = normalizeSemesterValue(rawSemester);
  if (!normSem) return false;
  const num = Number(normSem);
  if (academicLevel === 'DIPLOMA' && num > 6) return false;

  if (academicLevel === 'DIPLOMA' || academicLevel === 'DEGREE') {
    const match = masterSemesters.find(
      (s) => s.semester_code === normSem || s.semester_number === num
    );
    if (match?.academic_levels && match.academic_levels.length > 0) {
      return match.academic_levels.includes(academicLevel);
    }
    return academicLevel === 'DEGREE' || num <= 6;
  }
  return num >= 1 && num <= 8;
}

/** Filters active DB master semester rows by Course Type (`DIPLOMA` -> 1..6, `DEGREE` -> 1..8). */
export function getSemestersForCourse(
  masterSemesters: SemesterRow[],
  academicLevel?: CourseFilterLevel
): SemesterRow[] {
  if (academicLevel !== 'DIPLOMA' && academicLevel !== 'DEGREE') {
    return masterSemesters;
  }
  return masterSemesters.filter((s) => {
    const levels = s.academic_levels ?? getDefaultLevelsForSemNumber(s.semester_number);
    return levels.includes(academicLevel);
  });
}

/**
 * Filters active DB master semester rows by optional Course Type and Academic Year
 * (FY -> 1,2 | SY -> 3,4 | TY -> 5,6 | Final Year -> 7,8 for Degree only).
 */
export function getSemestersForAcademicYear(
  masterSemesters: SemesterRow[],
  academicYear?: string | null,
  academicLevel?: CourseFilterLevel
): SemesterRow[] {
  const courseScoped = getSemestersForCourse(masterSemesters, academicLevel);
  const trimmed = (academicYear ?? '').trim();
  if (!trimmed) return courseScoped;
  const normYear = normalizeAcademicYear(trimmed);
  if (!normYear) return [];
  if (academicLevel === 'DIPLOMA' && normYear === 'Final Year') return [];
  return courseScoped.filter((s) => s.academic_year === normYear);
}

/** Looks up the canonical Academic Year ('FY' | 'SY' | 'TY' | 'Final Year') for a semester code from DB master rows. */
export function deriveAcademicYearFromSemester(
  rawSemester: unknown,
  masterSemesters: SemesterRow[]
): AcademicYearCode | null {
  const normSem = normalizeSemesterValue(rawSemester);
  if (!normSem) return null;
  const match = masterSemesters.find(
    (s) => s.semester_code === normSem || String(s.semester_number) === normSem
  );
  return match?.academic_year ?? getExpectedAcademicYearForSemNumber(Number(normSem));
}

/**
 * Normalizes valid semester representations ('5', 5, '07', 'Sem 7', 'Semester 8')
 * to canonical string code '1'..'8'. Optionally enforces Course Type max bounds ('DIPLOMA' -> 1..6).
 */
export function normalizeSemesterValue(
  raw: unknown,
  options?: { academicLevel?: CourseFilterLevel }
): string | null {
  if (raw === null || raw === undefined) return null;
  let num: number | null = null;

  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > 8) return null;
    num = raw;
  } else {
    const cleaned = String(raw).trim().toLowerCase();
    if (!cleaned) return null;
    const match = /^(?:sem(?:ester)?[\s_-]*)?0*([1-8])$/.exec(cleaned);
    if (!match) return null;
    num = Number(match[1]);
  }

  if (options?.academicLevel === 'DIPLOMA' && num > 6) {
    return null;
  }
  return String(num);
}

/** Validates a semester value against allowed course bounds (1..6 Diploma, 1..8 Degree) and DB master rows. */
export function validateSemesterSelection(
  raw: unknown,
  masterSemesters: SemesterRow[],
  options?: { required?: boolean; academicLevel?: CourseFilterLevel }
): SemesterValidationResult {
  const required = options?.required ?? true;
  const academicLevel = options?.academicLevel;
  const rawStr = raw === null || raw === undefined ? '' : String(raw).trim();

  if (!rawStr) {
    if (required) {
      return {
        valid: false,
        value: null,
        semesterId: null,
        academicYear: null,
        error:
          academicLevel === 'DIPLOMA'
            ? 'Please select a valid Diploma semester (Semester 1 to Semester 6).'
            : academicLevel === 'DEGREE'
              ? 'Please select a valid Degree semester (Semester 1 to Semester 8).'
              : 'Please select a valid semester (1–6 for Diploma, 1–8 for Degree).',
      };
    }
    return { valid: true, value: null, semesterId: null, academicYear: null };
  }

  const normalized = normalizeSemesterValue(rawStr);
  if (!normalized) {
    return {
      valid: false,
      value: null,
      semesterId: null,
      academicYear: null,
      error: `Invalid semester "${rawStr}". Allowed semesters are 1 to 6 for Diploma and 1 to 8 for Degree.`,
    };
  }

  const semNum = Number(normalized);
  if (academicLevel === 'DIPLOMA' && semNum > 6) {
    return {
      valid: false,
      value: null,
      semesterId: null,
      academicYear: null,
      error: `Diploma courses support only Semester 1 to Semester 6. Semester ${normalized} applies only to Degree courses.`,
    };
  }

  if (masterSemesters.length > 0) {
    const match = masterSemesters.find(
      (s) => s.semester_code === normalized || String(s.semester_number) === normalized
    );
    if (!match) {
      const hint =
        semNum >= 7
          ? ' (Course-wise Semester configuration for Semesters 7 & 8 is not enabled yet.)'
          : '';
      return {
        valid: false,
        value: null,
        semesterId: null,
        academicYear: null,
        error: `Semester ${normalized} is not enabled in the active semesters master list.${hint}`,
      };
    }
    if (!isSemesterValidForCourse(normalized, academicLevel, masterSemesters)) {
      return {
        valid: false,
        value: null,
        semesterId: null,
        academicYear: null,
        error: `Diploma courses support only Semester 1 to Semester 6. Semester ${normalized} belongs to Degree courses.`,
      };
    }
    return {
      valid: true,
      value: match.semester_code,
      semesterId: match.id,
      academicYear: match.academic_year,
    };
  }

  return {
    valid: true,
    value: normalized,
    semesterId: null,
    academicYear: getExpectedAcademicYearForSemNumber(semNum),
  };
}

/** Checks if a semester value belongs to the given Academic Year using DB master rows. */
export function isSemesterCompatibleWithYear(
  rawSemester: unknown,
  rawYear: unknown,
  masterSemesters: SemesterRow[],
  academicLevel?: CourseFilterLevel
): boolean {
  const normSem = normalizeSemesterValue(rawSemester);
  const normYear = normalizeAcademicYear(rawYear);
  if (!normSem || !normYear) return false;
  if (!isYearValidForCourse(normYear, academicLevel)) return false;
  if (!isSemesterValidForCourse(normSem, academicLevel, masterSemesters)) return false;

  if (masterSemesters.length > 0) {
    return masterSemesters.some(
      (s) =>
        (s.semester_code === normSem || String(s.semester_number) === normSem) &&
        s.academic_year === normYear
    );
  }

  return getExpectedAcademicYearForSemNumber(Number(normSem)) === normYear;
}

/** Returns allowed semester label hint for an Academic Year from DB master rows. */
export function describeAllowedSemestersForYear(
  year: AcademicYearCode,
  masterSemesters: SemesterRow[]
): string {
  const matching = masterSemesters.filter((s) => s.academic_year === year);
  if (matching.length > 0) {
    return matching.map((s) => s.display_name).join(' or ');
  }
  if (year === 'FY') return 'Semester 1 or Semester 2';
  if (year === 'SY') return 'Semester 3 or Semester 4';
  if (year === 'TY') return 'Semester 5 or Semester 6';
  return 'Semester 7 or Semester 8';
}

/**
 * Validates Course Type (optional), Academic Year (FY/SY/TY/Final Year), and Semester (1..6 / 1..8)
 * against the course-wise semester mapping rules.
 */
export function validateYearSemesterCombination(
  rawYear: unknown,
  rawSemester: unknown,
  masterSemesters: SemesterRow[],
  options?: { allowEmptyPair?: boolean; academicLevel?: CourseFilterLevel }
): YearSemesterValidationResult {
  const yearStr = rawYear === null || rawYear === undefined ? '' : String(rawYear).trim();
  const semStr = rawSemester === null || rawSemester === undefined ? '' : String(rawSemester).trim();
  const academicLevel = options?.academicLevel;

  if (options?.allowEmptyPair && !yearStr && !semStr) {
    return { valid: true, year: null, semester: null, semesterId: null };
  }

  const normYear = normalizeAcademicYear(yearStr);
  if (!yearStr) {
    return {
      valid: false,
      year: null,
      semester: null,
      semesterId: null,
      error:
        academicLevel === 'DIPLOMA'
          ? 'Please select a valid Academic Year (FY, SY, or TY).'
          : 'Please select a valid Academic Year (FY, SY, TY, or Final Year).',
    };
  }
  if (!normYear) {
    return {
      valid: false,
      year: null,
      semester: null,
      semesterId: null,
      error: `Invalid Academic Year "${yearStr}". Allowed values are FY (First Year), SY (Second Year), TY (Third Year), and Final Year (Degree).`,
    };
  }

  if (academicLevel === 'DIPLOMA' && normYear === 'Final Year') {
    return {
      valid: false,
      year: null,
      semester: null,
      semesterId: null,
      error: 'Diploma courses support only FY, SY, and TY (Semesters 1 to 6). Final Year (Semesters 7 & 8) applies only to Degree courses.',
    };
  }

  const semCheck = validateSemesterSelection(semStr, masterSemesters, {
    required: true,
    academicLevel,
  });
  if (!semCheck.valid || !semCheck.value) {
    return {
      valid: false,
      year: normYear,
      semester: null,
      semesterId: null,
      error: semCheck.error,
    };
  }

  if (!isSemesterCompatibleWithYear(semCheck.value, normYear, masterSemesters, academicLevel)) {
    const allowedText = describeAllowedSemestersForYear(normYear, masterSemesters);
    return {
      valid: false,
      year: normYear,
      semester: null,
      semesterId: null,
      error: `Invalid Academic Year and Semester combination: ${ACADEMIC_YEAR_LABELS[normYear]} allows only ${allowedText} (received Semester ${semCheck.value}).`,
    };
  }

  return {
    valid: true,
    year: normYear,
    semester: semCheck.value,
    semesterId: semCheck.semesterId,
  };
}

/** Keeps Academic Year only if still valid for nextLevel (`Final Year` clears when switching to `DIPLOMA`). */
export function resolveYearAfterCourseChange(
  currentYear: string,
  nextLevel: CourseFilterLevel,
  mode: 'form' | 'filter' = 'form'
): string {
  const trimmed = (currentYear ?? '').trim();
  if (!trimmed) return '';
  if (!nextLevel || nextLevel === 'ALL') {
    return mode === 'filter' ? normalizeAcademicYear(trimmed) ?? trimmed : '';
  }
  const normYear = normalizeAcademicYear(trimmed);
  if (!normYear) return mode === 'filter' ? trimmed : '';
  return isYearValidForCourse(normYear, nextLevel) ? normYear : '';
}

/** Keeps Semester only if still valid for nextLevel (`7` and `8` clear when switching to `DIPLOMA`). */
export function resolveSemesterAfterCourseChange(
  currentSemester: string,
  nextLevel: CourseFilterLevel,
  masterSemesters: SemesterRow[],
  mode: 'form' | 'filter' = 'form'
): string {
  const trimmed = (currentSemester ?? '').trim();
  if (!trimmed) return '';
  if (!nextLevel || nextLevel === 'ALL') {
    return mode === 'filter' ? normalizeSemesterValue(trimmed) ?? trimmed : '';
  }
  const normSem = normalizeSemesterValue(trimmed);
  if (!normSem) return mode === 'filter' ? trimmed : '';
  return isSemesterValidForCourse(normSem, nextLevel, masterSemesters) ? normSem : '';
}

/** Keeps selected semester only if it remains compatible with nextYear and Course Type; clears incompatible selections. */
export function resolveSemesterAfterYearChange(
  currentSemester: string,
  nextYear: string,
  masterSemesters: SemesterRow[],
  mode: 'form' | 'filter' = 'form',
  academicLevel?: CourseFilterLevel
): string {
  const trimmedSem = (currentSemester ?? '').trim();
  if (!trimmedSem) return '';
  if (academicLevel && academicLevel !== 'ALL' && !isSemesterValidForCourse(trimmedSem, academicLevel, masterSemesters)) {
    return '';
  }
  const trimmedNext = (nextYear ?? '').trim();
  if (!trimmedNext) {
    return mode === 'filter' ? normalizeSemesterValue(trimmedSem) ?? trimmedSem : '';
  }
  return isSemesterCompatibleWithYear(trimmedSem, trimmedNext, masterSemesters, academicLevel)
    ? normalizeSemesterValue(trimmedSem) ?? trimmedSem
    : '';
}

/** Formats stored semester values safely (handles null, '7', 'Semester 8', and legacy strings). */
export function formatSemesterLabel(
  raw?: string | number | null,
  masterSemesters?: SemesterRow[],
  variant: 'full' | 'short' = 'full'
): string {
  if (raw === null || raw === undefined) return '—';
  const trimmed = String(raw).trim();
  if (!trimmed) return '—';

  const normalized = normalizeSemesterValue(trimmed);
  if (normalized) {
    const match = masterSemesters?.find(
      (s) => s.semester_code === normalized || String(s.semester_number) === normalized
    );
    if (variant === 'short') return `Sem ${normalized}`;
    return match?.display_name ?? `Semester ${normalized}`;
  }

  return trimmed;
}

/** Numeric sort key for semesters (1..8 first, then legacy strings alphabetically). */
export function getSemesterSortKey(raw?: string | null): number {
  const norm = normalizeSemesterValue(raw);
  return norm ? Number(norm) : 99;
}

/** Compares a record academic year against a filter selection consistently across 'FY', 'Final Year', 'BE', etc. */
export function matchesYearFilter(
  recordYear: string | null | undefined,
  filterYear: string
): boolean {
  const filterTrim = filterYear.trim();
  if (!filterTrim) return true;
  const recTrim = (recordYear ?? '').trim();
  if (!recTrim) return false;

  const normRec = normalizeAcademicYear(recTrim);
  const normFilter = normalizeAcademicYear(filterTrim);
  if (normRec && normFilter) {
    return normRec === normFilter;
  }
  return recTrim.toLowerCase() === filterTrim.toLowerCase();
}

/** Compares a record semester against a filter selection consistently across '7', 'Sem 7', 'Semester 7'. */
export function matchesSemesterFilter(
  recordSemester: string | null | undefined,
  filterValue: string
): boolean {
  const filterTrim = filterValue.trim();
  if (!filterTrim) return true;
  const recTrim = (recordSemester ?? '').trim();
  if (!recTrim) return false;

  const normRec = normalizeSemesterValue(recTrim);
  const normFilter = normalizeSemesterValue(filterTrim);
  if (normRec && normFilter) {
    return normRec === normFilter;
  }
  return recTrim.toLowerCase() === filterTrim.toLowerCase();
}

/** Builds Academic Year dropdown options strictly from course-scoped DB master semesters. */
export function buildAcademicYearOptions(
  masterSemesters: SemesterRow[],
  existingValues: Array<string | null | undefined> = [],
  mode: 'form' | 'filter' = 'form',
  academicLevel?: CourseFilterLevel
): { value: string; label: string }[] {
  const courseSemesters = getSemestersForCourse(masterSemesters, academicLevel);
  const opts: { value: string; label: string }[] = [];
  const seen = new Set<string>();

  courseSemesters.forEach((s) => {
    const code = s.academic_year;
    if (academicLevel === 'DIPLOMA' && code === 'Final Year') return;
    if (seen.has(code)) return;
    seen.add(code);
    opts.push({
      value: code,
      label: ACADEMIC_YEAR_LABELS[code],
    });
  });

  if (mode === 'filter') {
    existingValues.forEach((raw) => {
      const trimmed = (raw ?? '').trim();
      if (!trimmed) return;
      const norm = normalizeAcademicYear(trimmed);
      if (academicLevel === 'DIPLOMA' && norm === 'Final Year') return;
      const val = norm ?? trimmed;
      const key = val.toLowerCase();
      if (seen.has(key) || (norm && seen.has(norm))) return;
      seen.add(norm ?? key);
      opts.push({
        value: val,
        label: norm ? ACADEMIC_YEAR_LABELS[norm] : `${trimmed} (Legacy)`,
      });
    });
  }

  opts.sort(
    (a, b) =>
      getAcademicYearSortKey(a.value) - getAcademicYearSortKey(b.value) ||
      a.label.localeCompare(b.label)
  );

  return opts;
}

/**
 * Builds dropdown options from DB master semesters (1..6 for Diploma, 1..8 for Degree,
 * optionally filtered by Academic Year), without showing Semesters 7 or 8 for Diploma.
 */
export function buildSemesterFilterOptions(
  masterSemesters: SemesterRow[],
  existingValues: Array<string | null | undefined> = [],
  academicYear?: string,
  academicLevel?: CourseFilterLevel
): { value: string; label: string }[] {
  const scopedMaster = getSemestersForAcademicYear(masterSemesters, academicYear, academicLevel);
  const opts = scopedMaster.map((s) => ({
    value: s.semester_code,
    label: s.display_name,
  }));

  const knownCodes = new Set(scopedMaster.map((s) => s.semester_code));
  const legacySeen = new Set<string>();
  const yearFilterNorm = normalizeAcademicYear(academicYear);

  existingValues.forEach((v) => {
    const trimmed = (v ?? '').trim();
    if (!trimmed) return;
    const norm = normalizeSemesterValue(trimmed);
    if (norm && !isSemesterValidForCourse(norm, academicLevel, masterSemesters)) return;

    if (yearFilterNorm) {
      if (!norm || !isSemesterCompatibleWithYear(norm, yearFilterNorm, masterSemesters, academicLevel)) return;
    } else if (academicYear && academicYear.trim()) {
      return;
    }

    if (norm && knownCodes.has(norm)) return;
    const key = (norm ?? trimmed).toLowerCase();
    if (legacySeen.has(key)) return;
    legacySeen.add(key);
    opts.push({
      value: norm ?? trimmed,
      label: norm ? `Semester ${norm}` : `${trimmed} (Legacy)`,
    });
  });

  opts.sort(
    (a, b) =>
      getSemesterSortKey(a.value) - getSemesterSortKey(b.value) ||
      a.label.localeCompare(b.label)
  );

  return opts;
}

/**
 * Matches allocated timetable/enrollment semester codes against course-scoped DB master list,
 * displaying master `display_name` values ('Semester 1'..'Semester 8') in numeric order.
 */
export function buildMasterSelectOptionsFromCodes(
  masterSemesters: SemesterRow[],
  codes: Array<string | null | undefined>,
  academicLevel?: CourseFilterLevel
): { value: string; label: string }[] {
  const scopedMaster = getSemestersForCourse(masterSemesters, academicLevel);
  const presentCodes = new Set<string>();
  const legacyExtras: { value: string; label: string }[] = [];

  codes.forEach((raw) => {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return;
    const norm = normalizeSemesterValue(trimmed);
    if (norm) {
      if (isSemesterValidForCourse(norm, academicLevel, masterSemesters)) {
        presentCodes.add(norm);
      }
    } else if (!legacyExtras.some((x) => x.value.toLowerCase() === trimmed.toLowerCase())) {
      legacyExtras.push({ value: trimmed, label: trimmed });
    }
  });

  const ordered = scopedMaster
    .filter((s) => presentCodes.has(s.semester_code))
    .map((s) => ({ value: s.semester_code, label: s.display_name }));

  if (scopedMaster.length === 0 && presentCodes.size > 0) {
    Array.from(presentCodes)
      .sort((a, b) => Number(a) - Number(b))
      .forEach((code) => ordered.push({ value: code, label: `Semester ${code}` }));
  }

  return [...ordered, ...legacyExtras];
}
