import type * as XlsxType from 'xlsx';
import { AcademicLevel, BranchRow, STANDARD_BRANCH_CATALOG } from './adminHelpers';
import { HodBranchScope } from './hodHelpers';
import { sanitizeText, validateEmail, validatePersonName } from './security';
import {
  AcademicYearCode,
  deriveAcademicYearFromSemester,
  normalizeAcademicYear,
  normalizeSemesterValue,
  SemesterRow,
  validateSemesterSelection,
  validateYearSemesterCombination,
} from './semesterHelpers';

export interface ExistingStudentScopeRef {
  id?: string;
  roll_no: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: string | null;
  semester: string;
}

export interface ParsedImportStudentRow {
  sheetName: string;
  rowNumber: number;
  roll_no: string;
  name: string;
  email: string | null;
  academic_level: AcademicLevel;
  branch_id: string | null;
  branch_name: string;
  class_name: string;
  semester: string;
  academic_year: AcademicYearCode;
}

export interface ImportValidationIssue {
  sheetName: string;
  rowNumber: number;
  roll_no: string;
  message: string;
}

export interface SkippedImportRow {
  sheetName: string;
  rowNumber: number;
  roll_no: string;
  name: string;
  branch_name: string;
  class_name: string;
  semester: string;
  reason: string;
}

export interface SheetSummary {
  sheetName: string;
  branchName: string | null;
  className: string | null;
  nonEmptyRows: number;
  validRows: number;
  skippedRows: number;
  failedRows: number;
  status: 'READY' | 'EMPTY_SKIPPED' | 'ERROR';
}

export interface ParsedWorkbookResult {
  courseType: AcademicLevel;
  inferredCourseType: AcademicLevel | null;
  sheets: SheetSummary[];
  readyRows: ParsedImportStudentRow[];
  skippedExistingRows: SkippedImportRow[];
  validationErrors: ImportValidationIssue[];
  totalRecords: number;
  missingOptionalEmailCount: number;
  duplicateWorkbookCount: number;
  canImport: boolean;
}

const normalizeHeader = (h: string): string => h.trim().toLowerCase().replace(/[\s_-]+/g, '');

const pickField = (row: Record<string, unknown>, aliases: string[]): string => {
  for (const key of Object.keys(row)) {
    if (aliases.includes(normalizeHeader(key))) {
      return String(row[key] ?? '').replace(/\u00A0/g, ' ').trim();
    }
  }
  return '';
};

const isBlankSheetRow = (raw: Record<string, unknown>): boolean =>
  Object.values(raw).every((val) => String(val ?? '').replace(/\u00A0/g, ' ').trim() === '');

function getKnownBranchNamesForLevel(level: AcademicLevel, branches: BranchRow[]): string[] {
  const fromDb = branches
    .filter((b) => b.academic_level === level && b.status === 'ACTIVE')
    .map((b) => b.branch_name.trim());
  if (fromDb.length > 0) return fromDb;
  return STANDARD_BRANCH_CATALOG.filter((b) => b.academic_level === level).map((b) => b.branch_name);
}

/**
 * Resolves `Branch_Class` sheet names such as `Computer_A`, `Computer_B`,
 * `CS-IOT_A`, `Mechanical_A`, or `DESH_A` strictly under the chosen Course Type.
 */
export function parseStudentSheetName(
  sheetName: string,
  courseType: AcademicLevel,
  branches: BranchRow[]
): {
  valid: boolean;
  isGenericLegacySheet: boolean;
  branchName: string | null;
  branchId: string | null;
  className: string | null;
  belongsToOtherCourse?: AcademicLevel | null;
  error?: string;
} {
  const cleaned = sheetName.trim();
  const genericNames = new Set(['sheet1', 'sheet 1', 'students', 'studentlist', 'student_list', 'data']);
  if (genericNames.has(cleaned.toLowerCase())) {
    return {
      valid: false,
      isGenericLegacySheet: true,
      branchName: null,
      branchId: null,
      className: null,
    };
  }

  const sepIdx = cleaned.indexOf('_');
  if (sepIdx <= 0 || sepIdx >= cleaned.length - 1) {
    return {
      valid: false,
      isGenericLegacySheet: false,
      branchName: null,
      branchId: null,
      className: null,
      error: `Sheet "${cleaned}" must follow "Branch_Class" naming (e.g. Computer_A, CS-IOT_A).`,
    };
  }

  const branchToken = cleaned.slice(0, sepIdx).trim();
  const classToken = sanitizeText(cleaned.slice(sepIdx + 1).replace(/^_+|_+$/g, ''), 30);

  if (!branchToken || !classToken) {
    return {
      valid: false,
      isGenericLegacySheet: false,
      branchName: null,
      branchId: null,
      className: null,
      error: `Sheet "${cleaned}" is missing branch or class segment ("Branch_Class").`,
    };
  }

  const dbBranch = branches.find(
    (b) =>
      b.academic_level === courseType &&
      b.status === 'ACTIVE' &&
      b.branch_name.trim().toLowerCase() === branchToken.toLowerCase()
  );
  const catalogMatch = getKnownBranchNamesForLevel(courseType, branches).find(
    (name) => name.toLowerCase() === branchToken.toLowerCase()
  );

  if (!dbBranch && !catalogMatch) {
    const otherLevel: AcademicLevel = courseType === 'DIPLOMA' ? 'DEGREE' : 'DIPLOMA';
    const otherMatch = getKnownBranchNamesForLevel(otherLevel, branches).find(
      (name) => name.toLowerCase() === branchToken.toLowerCase()
    );
    return {
      valid: false,
      isGenericLegacySheet: false,
      branchName: null,
      branchId: null,
      className: classToken,
      belongsToOtherCourse: otherMatch ? otherLevel : null,
      error: otherMatch
        ? `Sheet "${cleaned}": Branch "${branchToken}" belongs to ${otherLevel}, not ${courseType}.`
        : `Sheet "${cleaned}": Unknown ${courseType} branch "${branchToken}".`,
    };
  }

  return {
    valid: true,
    isGenericLegacySheet: false,
    branchName: dbBranch?.branch_name ?? catalogMatch!,
    branchId: dbBranch?.id ?? null,
    className: classToken,
  };
}

export function inferCourseTypeFromWorkbook(
  fileName: string,
  sheetNames: string[]
): AcademicLevel | null {
  const lowerFile = fileName.toLowerCase();
  const hasDipName = /\bdiploma\b/.test(lowerFile) || lowerFile.includes('diploma_');
  const hasDegName = /\bdegree\b/.test(lowerFile) || lowerFile.includes('degree_');
  if (hasDipName && !hasDegName) return 'DIPLOMA';
  if (hasDegName && !hasDipName) return 'DEGREE';

  let dipExclusive = false;
  let degExclusive = false;
  for (const s of sheetNames) {
    const branchToken = s.trim().split('_')[0]?.toLowerCase() ?? '';
    if (branchToken === 'if' || branchToken === 'desh') dipExclusive = true;
    if (branchToken === 'cs-iot' || branchToken === 'extc') degExclusive = true;
  }
  if (dipExclusive && !degExclusive) return 'DIPLOMA';
  if (degExclusive && !dipExclusive) return 'DEGREE';
  return null;
}

export async function parseStudentImportWorkbookAsync(params: {
  buffer: ArrayBuffer;
  fileName: string;
  selectedCourseType: AcademicLevel;
  branches: BranchRow[];
  semesters: SemesterRow[];
  existingStudents: ExistingStudentScopeRef[];
  hodScope?: HodBranchScope | null;
}): Promise<ParsedWorkbookResult> {
  const XLSX = await import('xlsx');
  return parseStudentImportWorkbookWithXlsx(XLSX, params);
}

export function parseStudentImportWorkbookWithXlsx(
  XLSX: typeof XlsxType,
  params: {
    buffer: ArrayBuffer;
    fileName: string;
    selectedCourseType: AcademicLevel;
    branches: BranchRow[];
    semesters: SemesterRow[];
    existingStudents: ExistingStudentScopeRef[];
    hodScope?: HodBranchScope | null;
  }
): ParsedWorkbookResult {
  const { buffer, fileName, selectedCourseType, branches, semesters, existingStudents, hodScope } = params;
  const MAX_XLSX_SHEETS = 25;
  const MAX_XLSX_RAW_ROWS_PER_SHEET = 6000;
  const workbook = XLSX.read(buffer, { type: 'array', sheetRows: MAX_XLSX_RAW_ROWS_PER_SHEET });
  const sheetNames = workbook.SheetNames ?? [];
  const inferredCourseType = inferCourseTypeFromWorkbook(fileName, sheetNames);

  const validationErrors: ImportValidationIssue[] = [];
  const readyRows: ParsedImportStudentRow[] = [];
  const skippedExistingRows: SkippedImportRow[] = [];
  const sheetSummaries: SheetSummary[] = [];

  if (sheetNames.length > MAX_XLSX_SHEETS) {
    validationErrors.push({
      sheetName: 'Workbook',
      rowNumber: 0,
      roll_no: '',
      message: `Workbook has ${sheetNames.length} sheets; maximum supported per import is ${MAX_XLSX_SHEETS}.`,
    });
    return {
      courseType: selectedCourseType,
      inferredCourseType,
      sheets: [],
      readyRows: [],
      skippedExistingRows: [],
      validationErrors,
      totalRecords: 0,
      missingOptionalEmailCount: 0,
      duplicateWorkbookCount: 0,
      canImport: false,
    };
  }

  if (sheetNames.length === 0) {
    validationErrors.push({
      sheetName: 'Workbook',
      rowNumber: 0,
      roll_no: '',
      message: 'Excel workbook contains no sheets.',
    });
    return {
      courseType: selectedCourseType,
      inferredCourseType,
      sheets: [],
      readyRows: [],
      skippedExistingRows: [],
      validationErrors,
      totalRecords: 0,
      missingOptionalEmailCount: 0,
      duplicateWorkbookCount: 0,
      canImport: false,
    };
  }

  if (inferredCourseType && inferredCourseType !== selectedCourseType) {
    validationErrors.push({
      sheetName: 'Workbook',
      rowNumber: 0,
      roll_no: '',
      message: `Workbook "${fileName}" appears to be ${inferredCourseType}, which conflicts with selected Course Type (${selectedCourseType}).`,
    });
  }

  if (hodScope) {
    if (hodScope.invalid || !hodScope.branchName || !hodScope.academicLevel) {
      validationErrors.push({
        sheetName: 'Authorization',
        rowNumber: 0,
        roll_no: '',
        message: hodScope.error || 'HOD profile does not have a valid assigned Course Type and Branch.',
      });
    } else if (hodScope.academicLevel !== selectedCourseType) {
      validationErrors.push({
        sheetName: 'Authorization',
        rowNumber: 0,
        roll_no: '',
        message: `HOD assigned to ${hodScope.academicLevel} (${hodScope.branchName}) cannot import ${selectedCourseType} workbooks.`,
      });
    }
  }

  // Index existing DB students by normalized academic scope key
  const existingKeys = new Set<string>();
  for (const stu of existingStudents) {
    const normSem = normalizeSemesterValue(stu.semester) ?? String(stu.semester ?? '').trim();
    const rollKey = String(stu.roll_no ?? '').trim().toUpperCase();
    if (!rollKey || !normSem) continue;
    if (stu.branch_id) {
      existingKeys.add(`id::${rollKey}::${stu.branch_id}::${normSem}`);
    } else {
      const lvlKey = String(stu.academic_level ?? '').trim().toUpperCase();
      const brKey = String(stu.branch ?? '').trim().toLowerCase();
      existingKeys.add(`txt::${rollKey}::${lvlKey}::${brKey}::${normSem}`);
    }
  }

  const seenWorkbookKeys = new Map<string, { sheetName: string; rowNumber: number }>();
  let totalNonEmptyRows = 0;
  let duplicateWorkbookCount = 0;

  for (const sheetName of sheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    if (worksheet?.['!ref']) {
      const range = XLSX.utils.decode_range(worksheet['!ref']);
      if (range.e.r - range.s.r + 1 > MAX_XLSX_RAW_ROWS_PER_SHEET) {
        validationErrors.push({
          sheetName,
          rowNumber: 0,
          roll_no: '',
          message: `Sheet exceeds safe parser ceiling of ${MAX_XLSX_RAW_ROWS_PER_SHEET} rows.`,
        });
        break;
      }
    }
    const rawRowsAll = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet, {
      defval: '',
    });
    const indexedNonEmpty = rawRowsAll
      .map((raw, idx) => ({ raw, rowNumber: idx + 2 }))
      .filter((item) => !isBlankSheetRow(item.raw));

    if (indexedNonEmpty.length === 0) {
      const parsedMeta = parseStudentSheetName(sheetName, selectedCourseType, branches);
      sheetSummaries.push({
        sheetName,
        branchName: parsedMeta.branchName,
        className: parsedMeta.className,
        nonEmptyRows: 0,
        validRows: 0,
        skippedRows: 0,
        failedRows: 0,
        status: 'EMPTY_SKIPPED',
      });
      continue;
    }

    totalNonEmptyRows += indexedNonEmpty.length;
    if (totalNonEmptyRows > 5000) {
      validationErrors.push({
        sheetName,
        rowNumber: 0,
        roll_no: '',
        message: 'Workbook exceeds maximum supported limit of 5,000 student rows per import.',
      });
      break;
    }

    const sheetMeta = parseStudentSheetName(sheetName, selectedCourseType, branches);
    const allowSingleLegacySheet = sheetMeta.isGenericLegacySheet && sheetNames.length === 1;

    if (!sheetMeta.valid && !allowSingleLegacySheet) {
      validationErrors.push({
        sheetName,
        rowNumber: 0,
        roll_no: '',
        message: sheetMeta.error || `Invalid sheet name "${sheetName}". Expected format: Branch_Class (e.g. Computer_A).`,
      });
      sheetSummaries.push({
        sheetName,
        branchName: sheetMeta.branchName,
        className: sheetMeta.className,
        nonEmptyRows: indexedNonEmpty.length,
        validRows: 0,
        skippedRows: 0,
        failedRows: indexedNonEmpty.length,
        status: 'ERROR',
      });
      continue;
    }

    let sheetValid = 0;
    let sheetSkipped = 0;
    let sheetFailed = 0;

    for (const { raw, rowNumber } of indexedNonEmpty) {
      const roll_no = sanitizeText(
        pickField(raw, ['rollno', 'rollnumber', 'roll', 'enrollmentno', 'prn']),
        50
      );
      const nameRaw = pickField(raw, ['name', 'studentname', 'fullname']);
      const rawSem = sanitizeText(pickField(raw, ['semester', 'sem']), 30);
      const rawEmail = pickField(raw, ['email', 'emailid', 'mail']);
      const rawYear = sanitizeText(pickField(raw, ['year', 'academicyear']), 30);
      // Ignore blank PASSWORD and ID columns per specification; never trust uploaded plaintext passwords

      let rowBranchName = sheetMeta.branchName ?? '';
      let rowBranchId = sheetMeta.branchId ?? null;
      let rowClassName = sheetMeta.className ?? '';

      if (allowSingleLegacySheet) {
        const inlineBranch = sanitizeText(pickField(raw, ['branch', 'department', 'dept']), 80);
        const inlineClass = sanitizeText(pickField(raw, ['class', 'classname', 'division', 'div']), 30);
        const matchedBranch = branches.find(
          (b) =>
            b.academic_level === selectedCourseType &&
            b.status === 'ACTIVE' &&
            b.branch_name.trim().toLowerCase() === inlineBranch.toLowerCase()
        );
        rowBranchName = matchedBranch?.branch_name ?? inlineBranch;
        rowBranchId = matchedBranch?.id ?? null;
        rowClassName = inlineClass;
      }

      if (!roll_no) {
        sheetFailed++;
        validationErrors.push({ sheetName, rowNumber, roll_no: '', message: 'Missing ROLL_NO.' });
        continue;
      }

      const nameCheck = validatePersonName(nameRaw, 'Student Name');
      if (!nameCheck.valid) {
        sheetFailed++;
        validationErrors.push({
          sheetName,
          rowNumber,
          roll_no,
          message: nameCheck.error || 'Invalid NAME.',
        });
        continue;
      }

      let cleanEmail: string | null = null;
      if (rawEmail) {
        const emailCheck = validateEmail(rawEmail);
        if (!emailCheck.valid) {
          sheetFailed++;
          validationErrors.push({
            sheetName,
            rowNumber,
            roll_no,
            message: emailCheck.error || `Invalid EMAIL "${rawEmail}".`,
          });
          continue;
        }
        cleanEmail = emailCheck.value;
      }

      if (!rowBranchName || !rowClassName) {
        sheetFailed++;
        validationErrors.push({
          sheetName,
          rowNumber,
          roll_no,
          message: 'Missing Branch or Class.',
        });
        continue;
      }

      if (hodScope && !hodScope.invalid && hodScope.branchName) {
        const sameBranchId = rowBranchId && hodScope.branchId ? rowBranchId === hodScope.branchId : true;
        const sameName = rowBranchName.trim().toLowerCase() === hodScope.branchName.trim().toLowerCase();
        if (!sameBranchId || !sameName) {
          sheetFailed++;
          validationErrors.push({
            sheetName,
            rowNumber,
            roll_no,
            message: `Branch mismatch: "${rowBranchName}" is outside HOD assigned branch (${hodScope.branchName}).`,
          });
          continue;
        }
      }

      const semCheck = validateSemesterSelection(rawSem, semesters, {
        required: true,
        academicLevel: selectedCourseType,
      });
      if (!semCheck.valid || !semCheck.value) {
        sheetFailed++;
        validationErrors.push({
          sheetName,
          rowNumber,
          roll_no,
          message: semCheck.error || `Invalid SEMESTER "${rawSem}" for ${selectedCourseType}.`,
        });
        continue;
      }

      const derivedYear =
        semCheck.academicYear ?? deriveAcademicYearFromSemester(semCheck.value, semesters);
      if (!derivedYear) {
        sheetFailed++;
        validationErrors.push({
          sheetName,
          rowNumber,
          roll_no,
          message: `Cannot derive Academic Year from Semester ${semCheck.value}.`,
        });
        continue;
      }

      if (rawYear) {
        const normExplicitYear = normalizeAcademicYear(rawYear);
        const comboCheck = validateYearSemesterCombination(rawYear, semCheck.value, semesters, {
          academicLevel: selectedCourseType,
        });
        if (!normExplicitYear || !comboCheck.valid) {
          sheetFailed++;
          validationErrors.push({
            sheetName,
            rowNumber,
            roll_no,
            message: comboCheck.error || `Invalid YEAR "${rawYear}" for Semester ${semCheck.value}.`,
          });
          continue;
        }
      }

      const scopeIdentity = rowBranchId
        ? `${roll_no.toUpperCase()}::id:${rowBranchId}::${semCheck.value}`
        : `${roll_no.toUpperCase()}::${selectedCourseType}::${rowBranchName.toLowerCase()}::${semCheck.value}`;

      const prevLoc = seenWorkbookKeys.get(scopeIdentity);
      if (prevLoc) {
        sheetFailed++;
        duplicateWorkbookCount++;
        validationErrors.push({
          sheetName,
          rowNumber,
          roll_no,
          message: `Duplicate Roll No "${roll_no}" in ${selectedCourseType} ${rowBranchName} Semester ${semCheck.value} (already listed on sheet "${prevLoc.sheetName}", Row ${prevLoc.rowNumber}).`,
        });
        continue;
      }
      seenWorkbookKeys.set(scopeIdentity, { sheetName, rowNumber });

      const dbIdKey = rowBranchId ? `id::${roll_no.toUpperCase()}::${rowBranchId}::${semCheck.value}` : '';
      const dbTxtKey = `txt::${roll_no.toUpperCase()}::${selectedCourseType}::${rowBranchName.toLowerCase()}::${semCheck.value}`;
      const dbTxtNoLvlKey = `txt::${roll_no.toUpperCase()}::::${rowBranchName.toLowerCase()}::${semCheck.value}`;
      if ((dbIdKey && existingKeys.has(dbIdKey)) || existingKeys.has(dbTxtKey) || existingKeys.has(dbTxtNoLvlKey)) {
        sheetSkipped++;
        skippedExistingRows.push({
          sheetName,
          rowNumber,
          roll_no,
          name: nameCheck.value,
          branch_name: rowBranchName,
          class_name: rowClassName,
          semester: semCheck.value,
          reason: `Already registered under ${selectedCourseType} ${rowBranchName} Semester ${semCheck.value}.`,
        });
        continue;
      }

      sheetValid++;
      readyRows.push({
        sheetName,
        rowNumber,
        roll_no,
        name: nameCheck.value,
        email: cleanEmail,
        academic_level: selectedCourseType,
        branch_id: rowBranchId,
        branch_name: rowBranchName,
        class_name: rowClassName,
        semester: semCheck.value,
        academic_year: derivedYear,
      });
    }

    sheetSummaries.push({
      sheetName,
      branchName: sheetMeta.branchName,
      className: sheetMeta.className,
      nonEmptyRows: indexedNonEmpty.length,
      validRows: sheetValid,
      skippedRows: sheetSkipped,
      failedRows: sheetFailed,
      status: sheetFailed > 0 ? 'ERROR' : 'READY',
    });
  }

  if (totalNonEmptyRows === 0) {
    validationErrors.push({
      sheetName: 'Workbook',
      rowNumber: 0,
      roll_no: '',
      message: 'All sheets in the uploaded Excel file are empty (no student rows found).',
    });
  }

  return {
    courseType: selectedCourseType,
    inferredCourseType,
    sheets: sheetSummaries,
    readyRows,
    skippedExistingRows,
    validationErrors,
    totalRecords: totalNonEmptyRows,
    missingOptionalEmailCount: readyRows.filter((r) => !r.email).length,
    duplicateWorkbookCount,
    canImport: validationErrors.length === 0 && readyRows.length > 0,
  };
}
