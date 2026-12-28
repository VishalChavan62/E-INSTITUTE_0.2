import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  KeyRound,
  Layers,
  Upload,
  X,
} from 'lucide-react';
import { AcademicLevel, BranchRow } from '../../lib/adminHelpers';
import { HodBranchScope } from '../../lib/hodHelpers';
import {
  ALLOWED_SPREADSHEET_EXTENSIONS,
  MAX_SPREADSHEET_SIZE_BYTES,
  sanitizeErrorMessage,
  validateUploadFileAsync,
} from '../../lib/security';
import { SemesterRow } from '../../lib/semesterHelpers';
import {
  downloadStudentImportTemplate,
  ExistingStudentScopeRef,
  inferCourseTypeFromWorkbook,
  ParsedWorkbookResult,
  parseStudentImportWorkbookAsync,
} from '../../lib/studentImportParser';
import {
  downloadStudentCredentialsCsv,
  executeStudentBulkProvision,
  ImportBatchExecutionResult,
  ImportProgressSnapshot,
} from '../../lib/studentProvisioning';

interface StudentExcelImportPanelProps {
  mode: 'ADMIN' | 'HOD';
  branches: BranchRow[];
  semesters: SemesterRow[];
  existingStudents: ExistingStudentScopeRef[];
  hodScope?: HodBranchScope | null;
  onImportCompleted: () => void | Promise<void>;
}

const StudentExcelImportPanel: React.FC<StudentExcelImportPanelProps> = ({
  mode,
  branches,
  semesters,
  existingStudents,
  hodScope,
  onImportCompleted,
}) => {
  const lockedCourseType: AcademicLevel | null =
    mode === 'HOD' && hodScope && !hodScope.invalid && !hodScope.isGroupHod ? hodScope.academicLevel : null;

  const [courseType, setCourseType] = useState<AcademicLevel>(lockedCourseType ?? 'DIPLOMA');
  const effectiveCourseType = lockedCourseType ?? courseType;

  const [fileName, setFileName] = useState('');
  const [fileBuffer, setFileBuffer] = useState<ArrayBuffer | null>(null);
  const [parsed, setParsed] = useState<ParsedWorkbookResult | null>(null);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgressSnapshot | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [execError, setExecError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ImportBatchExecutionResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importLockRef = useRef(false);

  useEffect(() => {
    if (!fileBuffer || !fileName) {
      setParsed(null);
      setParsing(false);
      return;
    }

    let cancelled = false;
    setParsing(true);
    void parseStudentImportWorkbookAsync({
      buffer: fileBuffer,
      fileName,
      selectedCourseType: effectiveCourseType,
      branches,
      semesters,
      existingStudents,
      hodScope: mode === 'HOD' ? hodScope : null,
    })
      .then((res) => {
        if (!cancelled) setParsed(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setParsed(null);
          setFileError(sanitizeErrorMessage(err, 'Unable to parse spreadsheet workbook.'));
        }
      })
      .finally(() => {
        if (!cancelled) setParsing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fileBuffer, fileName, effectiveCourseType, branches, semesters, existingStudents, mode, hodScope]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileError(null);
    setExecError(null);
    setImportResult(null);

    const check = await validateUploadFileAsync(file, {
      allowedExtensions: ALLOWED_SPREADSHEET_EXTENSIONS,
      maxSizeBytes: MAX_SPREADSHEET_SIZE_BYTES,
    });
    if (!check.valid) {
      setFileError(check.error || 'Please upload a valid .xlsx, .xls, or .csv workbook.');
      e.target.value = '';
      return;
    }

    try {
      const buf = await file.arrayBuffer();
      if (mode === 'ADMIN' || hodScope?.isGroupHod) {
        const XLSX = await import('xlsx');
        const wb = XLSX.read(buf, { type: 'array', bookSheets: true });
        if ((wb.SheetNames?.length ?? 0) > 25) {
          setFileError('Workbook exceeds maximum supported limit of 25 sheets.');
          return;
        }
        const inferred = inferCourseTypeFromWorkbook(file.name, wb.SheetNames ?? []);
        if (inferred) setCourseType(inferred);
      }
      setFileName(file.name);
      setFileBuffer(buf);
    } catch (err) {
      setFileError(sanitizeErrorMessage(err, 'Unable to read spreadsheet file.'));
    } finally {
      e.target.value = '';
    }
  };

  const resetSelection = () => {
    setFileName('');
    setFileBuffer(null);
    setParsed(null);
    setFileError(null);
    setExecError(null);
  };

  const handleConfirmImport = async () => {
    if (!parsed || !parsed.canImport || importing || importLockRef.current) return;
    importLockRef.current = true;
    setExecError(null);
    setImportProgress({ processed: 0, total: parsed.readyRows.length, imported: 0, skipped: 0, failed: 0 });
    setImporting(true);
    try {
      const res = await executeStudentBulkProvision(parsed.courseType, parsed.readyRows, {
        onProgress: setImportProgress,
      });
      if (!res.ok) {
        setExecError(res.error || 'Student bulk import failed.');
        if (res.issuedCredentials.length > 0) {
          setImportResult(res);
          await onImportCompleted();
        }
        return;
      }
      setImportResult(res);
      setFileBuffer(null);
      setParsed(null);
      setFileName('');
      await onImportCompleted();
    } catch (err) {
      setExecError(sanitizeErrorMessage(err, 'Unexpected error during student provisioning.'));
    } finally {
      setImporting(false);
      setImportProgress(null);
      importLockRef.current = false;
    }
  };

  const disabledForHod =
    mode === 'HOD' &&
    (!hodScope ||
      hodScope.invalid ||
      (hodScope.isGroupHod ? (hodScope.assignedBranches?.length ?? 0) === 0 : !hodScope.branchName));

  const handleDownloadTemplate = async (targetLevel: AcademicLevel) => {
    setFileError(null);
    try {
      await downloadStudentImportTemplate(targetLevel, { isGroupHod: Boolean(hodScope?.isGroupHod) });
    } catch (err) {
      setFileError(sanitizeErrorMessage(err, 'Unable to download Excel template.'));
    }
  };

  return (
    <div className="no-print card-fintech space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="section-title flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
            Student Excel Import
          </h2>
          <p className="mt-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
            Sheets: <code className="font-mono">Branch_Class</code> (e.g. <code className="font-mono">Computer_A</code>
            {!hodScope?.isGroupHod && (
              <>
                , <code className="font-mono">DESH_A</code>
              </>
            )}
            ){' '}or DESH Diploma sheets. Columns:{' '}
            <code className="font-mono">ROLL_NO | NAME | SEMESTER | EMAIL | PASSWORD | ID</code> (leave{' '}
            <code className="font-mono">PASSWORD</code> and <code className="font-mono">ID</code> blank).
          </p>
          {hodScope?.isGroupHod && (
            <p className="mt-1 text-[11px] font-medium text-[#1D4ED8] dark:text-[#00E5FF]">
              DESH Diploma sheets: <code className="font-mono">DESH-Civil-A</code>→DIP-CIVIL ·{' '}
              <code className="font-mono">DESH-Comp-A</code>→DIP-COMP ·{' '}
              <code className="font-mono">DESH-Mech-A</code>→DIP-MECH ·{' '}
              <code className="font-mono">DESH-IF-A</code>→DIP-IF ·{' '}
              <code className="font-mono">DESH-AIML-A</code>→DIP-AIML (FY · Sem 1–{hodScope.maxSemester ?? 2} only).
              Degree uses <code className="font-mono">Degree_Students_Template.xlsx</code> (<code className="font-mono">Computer_A</code>, <code className="font-mono">Civil_A</code>, <code className="font-mono">AIML_A</code>, <code className="font-mono">Mechanical_A</code>).
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(!lockedCourseType || lockedCourseType === 'DIPLOMA') && (
            <button
              type="button"
              onClick={() => void handleDownloadTemplate('DIPLOMA')}
              className="btn-inline-action text-xs"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Diploma Template
            </button>
          )}
          {(!lockedCourseType || lockedCourseType === 'DEGREE') && (
            <button
              type="button"
              onClick={() => void handleDownloadTemplate('DEGREE')}
              className="btn-inline-action text-xs"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Degree Template
            </button>
          )}
          {fileBuffer && (
            <button type="button" onClick={resetSelection} className="btn-inline-action text-xs">
              <X className="h-3.5 w-3.5" aria-hidden="true" /> Clear File
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 items-end">
        <div>
          <label htmlFor="stu-import-course" className="form-label">
            Workbook Course Type *
          </label>
          {lockedCourseType ? (
            <input
              id="stu-import-course"
              type="text"
              readOnly
              value={`${lockedCourseType} (${hodScope?.branchName ?? 'Assigned Branch'})`}
              className="w-full opacity-80 cursor-not-allowed"
            />
          ) : (
            <select
              id="stu-import-course"
              value={courseType}
              onChange={(e) => setCourseType(e.target.value as AcademicLevel)}
              disabled={importing}
              className="w-full"
            >
              <option value="DIPLOMA">
                {hodScope?.isGroupHod && hodScope.firstYearOnly
                  ? `Diploma (FY · Sem 1–${hodScope.maxSemester ?? 2} · 5 DESH branches)`
                  : 'Diploma (Semesters 1–6)'}
              </option>
              <option value="DEGREE">
                {hodScope?.isGroupHod && hodScope.firstYearOnly
                  ? `Degree (FY · Sem 1–${hodScope.maxSemester ?? 2} · 4 DESH branches)`
                  : 'Degree (Semesters 1–8)'}
              </option>
            </select>
          )}
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="stu-import-file" className="form-label">
            Select Excel Workbook (.xlsx, .xls, .csv)
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              id="stu-import-file"
              type="file"
              accept=".xlsx,.xls,.csv"
              disabled={disabledForHod || importing}
              onChange={handleFileChange}
              className="w-full sm:w-auto disabled:opacity-50"
            />
          </div>
        </div>
      </div>

      {fileError && <p role="alert" className="alert-error text-xs">{fileError}</p>}
      {execError && <p role="alert" className="alert-error text-xs">{execError}</p>}
      {parsing && (
        <p role="status" className="text-xs font-medium text-[#2563EB] dark:text-[#00E5FF]">
          Parsing Excel sheets &amp; validating records…
        </p>
      )}

      {/* Pre-Save Multi-Sheet Preview & Validation */}
      {parsed && (
        <div className="space-y-3 rounded-xl border border-[#CBD5E1] bg-[#FAF8FE] p-4 dark:border-[#3B82F6]/25 dark:bg-[#19122A]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              <span className="badge-amethyst flex items-center gap-1">
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                {parsed.courseType}
              </span>
              <span className="badge-neutral tabular-nums">{parsed.totalRecords} Total Rows</span>
              <span className="badge-green tabular-nums">{parsed.readyRows.length} Ready to Import</span>
              <span className="badge-amber tabular-nums">
                {parsed.skippedExistingRows.length} Already Registered (Skipped)
              </span>
              {parsed.duplicateWorkbookCount > 0 && (
                <span className="badge-rose tabular-nums">
                  {parsed.duplicateWorkbookCount} Workbook Duplicate(s)
                </span>
              )}
              <span className={parsed.validationErrors.length > 0 ? 'badge-rose tabular-nums' : 'badge-amethyst tabular-nums'}>
                {parsed.validationErrors.length} Failed / Errors
              </span>
              <span className="badge-cyan tabular-nums">
                {parsed.missingOptionalEmailCount} Blank Email (Optional)
              </span>
            </div>
            <span className="min-w-0 max-w-full break-all text-xs text-[#64748B] dark:text-[#B8C7E8] font-mono">{fileName}</span>
          </div>

          {parsed.sheets.length > 0 && (
            <div className="table-shell" role="region" aria-label="Parsed Excel sheets summary" tabIndex={0}>
              <table className="min-w-[540px] text-xs">
                <caption className="sr-only">Parsed Excel sheets summary</caption>
                <thead>
                  <tr>
                    <th scope="col">Sheet Name</th>
                    <th scope="col">Course / Code</th>
                    <th scope="col">Branch</th>
                    <th scope="col">Class</th>
                    <th scope="col">Ready</th>
                    <th scope="col">Skipped</th>
                    <th scope="col">Failed</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.sheets.map((sh) => (
                    <tr key={sh.sheetName}>
                      <td className="font-mono font-semibold">{sh.sheetName}</td>
                      <td className="font-mono text-[11px]">{sh.academicLevel ? `${sh.academicLevel}${sh.branchCode ? ` · ${sh.branchCode}` : ''}` : '—'}</td>
                      <td>{sh.branchName ?? '—'}</td>
                      <td>{sh.className ?? '—'}</td>
                      <td className="tabular-nums font-semibold text-emerald-700 dark:text-emerald-300">{sh.validRows}</td>
                      <td className="tabular-nums text-amber-700 dark:text-amber-300">{sh.skippedRows}</td>
                      <td className="tabular-nums text-rose-700 dark:text-rose-300">{sh.failedRows}</td>
                      <td>
                        <span
                          className={
                            sh.status === 'READY'
                              ? 'badge-green'
                              : sh.status === 'EMPTY_SKIPPED'
                                ? 'badge-amber'
                                : 'badge-rose'
                          }
                        >
                          {sh.status === 'EMPTY_SKIPPED' ? 'Empty Sheet' : sh.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {parsed.validationErrors.length > 0 && (
            <div role="alert" className="alert-error space-y-1 text-xs">
              <div className="flex items-center gap-1.5 font-bold">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                Fix the following validation errors before saving:
              </div>
              <ul className="list-disc pl-5 space-y-0.5 max-h-40 overflow-y-auto">
                {parsed.validationErrors.slice(0, 25).map((err, i) => (
                  <li key={`${err.sheetName}-${err.rowNumber}-${i}`}>
                    <strong>{err.sheetName}</strong>
                    {err.rowNumber > 0 ? `, Row ${err.rowNumber}` : ''}
                    {err.roll_no ? ` (Roll ${err.roll_no})` : ''}: {err.message}
                  </li>
                ))}
                {parsed.validationErrors.length > 25 && (
                  <li>…and {parsed.validationErrors.length - 25} more validation error(s).</li>
                )}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-[#475569] dark:text-[#B8C7E8]">
              {parsed.canImport
                ? 'Ready to import students and generate credentials.'
                : parsed.validationErrors.length > 0
                  ? 'Fix errors before importing.'
                  : parsed.skippedExistingRows.length > 0
                    ? 'All rows already exist.'
                    : 'No valid rows available.'}
            </span>
            <button
              type="button"
              disabled={!parsed.canImport || importing}
              onClick={handleConfirmImport}
              className="btn-fintech text-xs sm:text-sm disabled:opacity-50"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              {importing
                ? importProgress
                  ? `Importing ${importProgress.processed}/${importProgress.total}…`
                  : 'Importing students…'
                : `Confirm & Import ${parsed.readyRows.length} Student(s)`}
            </button>
          </div>
        </div>
      )}

      {/* Post-Import One-Time Credential Summary & CSV Download */}
      {importResult && (
        <div className="space-y-3 rounded-xl border border-emerald-300 bg-emerald-50/70 p-4 dark:border-emerald-500/30 dark:bg-emerald-950/30">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-900 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                Import Summary: {importResult.summary.total} Total · {importResult.summary.imported} Imported ·{' '}
                {importResult.summary.skipped} Duplicate/Skipped · {importResult.summary.failed} Failed ·{' '}
                {importResult.issuedCredentials.filter((c) => !c.email).length} Blank Email (Editable Later)
              </div>
              <p className="text-xs text-emerald-800 dark:text-emerald-300">
                <KeyRound className="inline h-3.5 w-3.5 mr-1" aria-hidden="true" />
                <strong>One-Time Passwords:</strong> Shown once only. Download CSV before leaving this page.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {importResult.issuedCredentials.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    downloadStudentCredentialsCsv(
                      importResult.issuedCredentials,
                      `student_credentials_${(importResult.issuedCredentials[0]?.academic_level ?? 'bulk').toLowerCase()}`
                    )
                  }
                  className="btn-fintech text-xs"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download Credentials CSV ({importResult.issuedCredentials.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setImportResult(null)}
                className="btn-inline-action text-xs"
              >
                Dismiss
              </button>
            </div>
          </div>

          {importResult.issuedCredentials.length > 0 && (
            <div className="overflow-x-auto max-h-64 rounded-lg border border-emerald-200 bg-white dark:border-emerald-500/20 dark:bg-[#160F24]">
              <table className="min-w-[740px] text-xs">
                <caption className="sr-only">Issued student login credentials</caption>
                <thead>
                  <tr>
                    <th scope="col">Student ID</th>
                    <th scope="col">Roll No</th>
                    <th scope="col">Name</th>
                    <th scope="col">Course / Branch / Class</th>
                    <th scope="col">Year / Sem</th>
                    <th scope="col">Temporary Password</th>
                  </tr>
                </thead>
                <tbody>
                  {importResult.issuedCredentials.map((c) => (
                    <tr key={c.student_code}>
                      <td className="font-mono font-bold text-[#2563EB] dark:text-[#00E5FF]">{c.student_code}</td>
                      <td className="tabular-nums font-semibold">{c.roll_no}</td>
                      <td>{c.name}</td>
                      <td>{`${c.academic_level} · ${c.branch} (${c.class_name})`}</td>
                      <td>{`${c.year} · Sem ${c.semester}`}</td>
                      <td className="font-mono font-bold text-emerald-700 dark:text-emerald-300 select-all">
                        {c.temporary_password}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {importResult.results.some((r) => r.status === 'FAILED') && (
            <div className="rounded-lg border border-rose-200 bg-rose-50/80 p-3 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
              <strong>Failed Rows:</strong>
              <ul className="list-disc pl-5 mt-1 space-y-0.5 max-h-32 overflow-y-auto">
                {importResult.results
                  .filter((r) => r.status === 'FAILED')
                  .slice(0, 20)
                  .map((r, i) => (
                    <li key={`${r.roll_no}-${i}`}>
                      Roll {r.roll_no || '?'} ({r.name || '?'}): {r.reason || 'Failed'}
                    </li>
                  ))}
                {importResult.results.filter((r) => r.status === 'FAILED').length > 20 && (
                  <li>
                    …and {importResult.results.filter((r) => r.status === 'FAILED').length - 20} more failed row(s).
                  </li>
                )}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default StudentExcelImportPanel;
