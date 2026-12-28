import type { SupabaseClient } from '@supabase/supabase-js';
import { AcademicLevel } from './adminHelpers';
import { inspectEdgeInvokeFailure, invokeEdgeWithResilience } from './edgeInvokeHelper';
import { triggerBlobDownload } from './exportUtils';
import { sanitizeErrorMessage, sanitizeSpreadsheetCell, isSessionTokenValid } from './security';
import { supabase } from './supabaseClient';
import type { ParsedImportStudentRow } from './studentImportParser';

export interface IssuedStudentCredential {
  student_id: string;
  student_code: string;
  roll_no: string;
  name: string;
  email: string | null;
  academic_level: AcademicLevel;
  branch: string;
  class_name: string;
  year: string;
  semester: string;
  temporary_password: string;
}

export interface ImportBatchExecutionResult {
  ok: boolean;
  method?: 'edge' | 'rpc';
  summary: {
    total: number;
    imported: number;
    skipped: number;
    failed: number;
  };
  issuedCredentials: IssuedStudentCredential[];
  results: {
    roll_no: string;
    name: string;
    student_code?: string;
    branch?: string;
    class_name?: string;
    semester?: string;
    status: 'IMPORTED' | 'SKIPPED' | 'FAILED';
    reason?: string;
  }[];
  error?: string;
}

export interface StudentCredentialStatus {
  student_id: string;
  student_code: string | null;
  user_id: string | null;
  credential_issued_at: string | null;
  recovery_version: number;
  must_change_password: boolean;
  account_status: string;
  last_login_at: string | null;
}

export interface ReissueCredentialResult {
  ok: boolean;
  credential?: IssuedStudentCredential & { recovery_version: number };
  error?: string;
}

export interface StudentLoginResult {
  ok: boolean;
  mustChangePassword?: boolean;
  lockedSeconds?: number;
  error?: string;
}

export interface StudentRecoveryVerifyResult {
  ok: boolean;
  recoveryToken?: string;
  lockedSeconds?: number;
  error?: string;
}

export interface StudentRecoveryCompleteResult {
  ok: boolean;
  error?: string;
}

function isRpcMissingError(err: { code?: string; message?: string } | null, fnName: string): boolean {
  if (!err) return false;
  const msg = String(err.message ?? '').toLowerCase();
  return (
    err.code === 'PGRST202' ||
    msg.includes(fnName.toLowerCase()) ||
    msg.includes('could not find the function')
  );
}

export interface ImportProgressSnapshot {
  processed: number;
  total: number;
  imported: number;
  skipped: number;
  failed: number;
}

/**
 * Provisions imported students across multi-sheet workbooks in chunked batches:
 *  - Primary: Edge Function `student-auth-manager` (`import_students`)
 *  - Fallback (ONLY when Edge Function is undeployed 404): `student_import_batch_fallback` RPC (`029`)
 */
export async function executeStudentBulkProvision(
  courseType: AcademicLevel,
  rows: ParsedImportStudentRow[],
  deps: { client?: SupabaseClient; onProgress?: (snapshot: ImportProgressSnapshot) => void } = {}
): Promise<ImportBatchExecutionResult> {
  const client = deps.client ?? supabase;
  const { data: sessRes } = await client.auth.getSession();
  if (!isSessionTokenValid(sessRes.session)) {
    return {
      ok: false,
      summary: { total: rows.length, imported: 0, skipped: 0, failed: rows.length },
      issuedCredentials: [],
      results: [],
      error: 'Your session has expired. Please sign in again.',
    };
  }

  const allIssued: IssuedStudentCredential[] = [];
  const allResults: ImportBatchExecutionResult['results'] = [];
  let totalImported = 0;
  let totalSkipped = 0;
  let totalFailed = 0;
  let usedMethod: 'edge' | 'rpc' = 'edge';

  const batchKey =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  const chunkSize = 20;
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const chunk = rows.slice(offset, offset + chunkSize).map((r) => ({
      roll_no: r.roll_no,
      name: r.name,
      email: r.email,
      branch_id: r.branch_id ?? null,
      branch_name: r.branch_name,
      class_name: r.class_name,
      semester: r.semester,
    }));

    const chunkIdempotencyKey = `stu-import-${batchKey}-${offset}`;
    let useFallback = false;
    try {
      const { data: fnData, error: fnErr } = await invokeEdgeWithResilience<any>(
        (_signal, headers) =>
          client.functions.invoke('student-auth-manager', {
            body: {
              action: 'import_students',
              courseType,
              rows: chunk,
              idempotencyKey: chunkIdempotencyKey,
            },
            headers,
          }),
        { timeoutMs: 30_000, maxAttempts: 3, retryable: true, idempotencyKey: chunkIdempotencyKey, circuitKey: 'student-auth-manager' }
      );

      const payloadErr = (fnData as { error?: string } | null)?.error;
      if (!fnErr && !payloadErr && fnData) {
        const resObj = fnData as ImportBatchExecutionResult;
        totalImported += Number(resObj.summary?.imported ?? 0);
        totalSkipped += Number(resObj.summary?.skipped ?? 0);
        totalFailed += Number(resObj.summary?.failed ?? 0);
        if (Array.isArray(resObj.issuedCredentials)) allIssued.push(...resObj.issuedCredentials);
        if (Array.isArray(resObj.results)) allResults.push(...resObj.results);
        deps.onProgress?.({
          processed: Math.min(offset + chunk.length, rows.length),
          total: rows.length,
          imported: totalImported,
          skipped: totalSkipped,
          failed: totalFailed,
        });
        continue;
      }

      const inspected = await inspectEdgeInvokeFailure(fnData, fnErr, 'Student import request failed.');
      if (!inspected.fallbackAllowed) {
        return {
          ok: false,
          method: usedMethod,
          summary: { total: rows.length, imported: totalImported, skipped: totalSkipped, failed: rows.length - totalImported - totalSkipped },
          issuedCredentials: allIssued,
          results: allResults,
          error: inspected.errorMessage,
        };
      }
      useFallback = true;
    } catch (err) {
      return {
        ok: false,
        method: usedMethod,
        summary: { total: rows.length, imported: totalImported, skipped: totalSkipped, failed: rows.length - totalImported - totalSkipped },
        issuedCredentials: allIssued,
        results: allResults,
        error: sanitizeErrorMessage(err, 'Student import connection interrupted before confirmation. Refresh students before retrying to prevent duplicates.'),
      };
    }

    if (useFallback) {
      usedMethod = 'rpc';
      const { data: rpcData, error: rpcErr } = await client.rpc('student_import_batch_fallback', {
        p_course_type: courseType,
        p_rows: chunk,
      });

      if (rpcErr) {
        const migrationHint = isRpcMissingError(rpcErr, 'student_import_batch_fallback')
          ? 'Student import provisioning service is currently unavailable. Please contact your Administrator.'
          : sanitizeErrorMessage(rpcErr, 'Failed to provision imported students.');
        return {
          ok: false,
          summary: { total: rows.length, imported: totalImported, skipped: totalSkipped, failed: rows.length - totalImported - totalSkipped },
          issuedCredentials: allIssued,
          results: allResults,
          error: migrationHint,
        };
      }

      const resObj = rpcData as ImportBatchExecutionResult;
      totalImported += Number(resObj?.summary?.imported ?? 0);
      totalSkipped += Number(resObj?.summary?.skipped ?? 0);
      totalFailed += Number(resObj?.summary?.failed ?? 0);
      if (Array.isArray(resObj?.issuedCredentials)) allIssued.push(...resObj.issuedCredentials);
      if (Array.isArray(resObj?.results)) allResults.push(...resObj.results);
      deps.onProgress?.({
        processed: Math.min(offset + chunk.length, rows.length),
        total: rows.length,
        imported: totalImported,
        skipped: totalSkipped,
        failed: totalFailed,
      });
    }
  }

  return {
    ok: true,
    method: usedMethod,
    summary: {
      total: rows.length,
      imported: totalImported,
      skipped: totalSkipped,
      failed: totalFailed,
    },
    issuedCredentials: allIssued,
    results: allResults,
  };
}

/**
 * Fetches read-only credential & first-login status metadata via `get_student_credential_statuses`.
 * Never returns or requests passwords or hashes.
 */
export async function fetchStudentCredentialStatuses(
  studentIds?: string[],
  deps: { client?: SupabaseClient } = {}
): Promise<Map<string, StudentCredentialStatus>> {
  const client = deps.client ?? supabase;
  const map = new Map<string, StudentCredentialStatus>();
  const { data, error } = await client.rpc('get_student_credential_statuses', {
    p_student_ids: studentIds && studentIds.length > 0 ? studentIds : null,
  });
  if (error || !Array.isArray(data)) return map;
  for (const row of data as StudentCredentialStatus[]) {
    if (row.student_id) map.set(row.student_id, row);
  }
  return map;
}

/**
 * Generates or reissues a student's temporary password and invalidates the old recovery credential.
 */
export async function reissueStudentCredential(
  studentId: string,
  deps: { client?: SupabaseClient } = {}
): Promise<ReissueCredentialResult> {
  const client = deps.client ?? supabase;
  let useFallback = false;

  try {
    const { data: fnData, error: fnErr } = await invokeEdgeWithResilience<any>(
      (_signal, headers) =>
        client.functions.invoke('student-auth-manager', {
          body: { action: 'reissue_credential', studentId },
          headers,
        }),
      { timeoutMs: 12_000, retryable: false, circuitKey: 'student-auth-manager' }
    );
    const payloadErr = (fnData as { error?: string } | null)?.error;
    if (!fnErr && !payloadErr && fnData) {
      return { ok: true, credential: fnData as ReissueCredentialResult['credential'] };
    }
    const inspected = await inspectEdgeInvokeFailure(fnData, fnErr, 'Unable to issue student credential.');
    if (!inspected.fallbackAllowed) {
      return { ok: false, error: inspected.errorMessage };
    }
    useFallback = true;
  } catch (err) {
    return {
      ok: false,
      error: sanitizeErrorMessage(err, 'Unable to reach student credential service. Please retry.'),
    };
  }

  if (useFallback) {
    const { data, error } = await client.rpc('student_reissue_credential_fallback', {
      p_student_id: studentId,
    });
    if (error) {
      const msg = isRpcMissingError(error, 'student_reissue_credential_fallback')
        ? 'Student credential service is currently unavailable. Please contact your Administrator.'
        : sanitizeErrorMessage(error, 'Unable to reissue student credential.');
      return { ok: false, error: msg };
    }
    return { ok: true, credential: data as ReissueCredentialResult['credential'] };
  }

  return { ok: false, error: 'Unable to reissue student credential.' };
}

/**
 * Authenticates a student via Student ID + Password through server-side Edge Function (or SQL RPC fallback)
 * without exposing internal auth emails or leaking Student ID existence.
 */
export async function signInStudentWithId(
  studentId: string,
  password: string,
  deps: { client?: SupabaseClient } = {}
): Promise<StudentLoginResult> {
  const client = deps.client ?? supabase;
  const cleanId = studentId.trim().toUpperCase();
  if (!cleanId || !password) {
    return { ok: false, error: 'Invalid Student ID or password.' };
  }

  let useFallback = false;
  try {
    const { data: fnData, error: fnErr } = await invokeEdgeWithResilience<any>(
      (_signal, headers) =>
        client.functions.invoke('student-auth-manager', {
          body: { action: 'login_student', studentId: cleanId, password },
          headers,
        }),
      { timeoutMs: 12_000, retryable: false, circuitKey: 'student-auth-manager' }
    );
    const obj = fnData as {
      ok?: boolean;
      error?: string;
      lockedSeconds?: number;
      mustChangePassword?: boolean;
      session?: { access_token: string; refresh_token: string };
    } | null;

    if (!fnErr && obj?.ok && obj.session) {
      const { error: setSessErr } = await client.auth.setSession({
        access_token: obj.session.access_token,
        refresh_token: obj.session.refresh_token,
      });
      if (setSessErr) {
        return { ok: false, error: sanitizeErrorMessage(setSessErr, 'Unable to start authenticated student session.') };
      }
      return { ok: true, mustChangePassword: Boolean(obj.mustChangePassword) };
    }

    const inspected = await inspectEdgeInvokeFailure(fnData, fnErr, 'Invalid Student ID or password.');
    if (!inspected.fallbackAllowed) {
      return {
        ok: false,
        lockedSeconds: typeof obj?.lockedSeconds === 'number' ? obj.lockedSeconds : undefined,
        error: inspected.errorMessage || 'Invalid Student ID or password.',
      };
    }
    useFallback = true;
  } catch (err) {
    return {
      ok: false,
      error: sanitizeErrorMessage(err, 'Student login service is temporarily unreachable. Please retry.'),
    };
  }

  if (useFallback) {
    const { data: rpcData, error: rpcErr } = await client.rpc('student_verify_login_fallback', {
      p_student_code: cleanId,
      p_password: password,
    });
    if (rpcErr) {
      return {
        ok: false,
        error: isRpcMissingError(rpcErr, 'student_verify_login_fallback')
          ? 'Student ID authentication service is currently unavailable. Please contact your Administrator.'
          : 'Invalid Student ID or password.',
      };
    }
    const resObj = rpcData as { ok?: boolean; auth_email?: string; lockedSeconds?: number; error?: string } | null;
    if (!resObj?.ok || !resObj.auth_email) {
      return {
        ok: false,
        lockedSeconds: typeof resObj?.lockedSeconds === 'number' ? resObj.lockedSeconds : undefined,
        error: resObj?.error || 'Invalid Student ID or password.',
      };
    }

    const { error: authErr } = await client.auth.signInWithPassword({
      email: resObj.auth_email,
      password,
    });
    if (authErr) {
      return { ok: false, error: 'Invalid Student ID or password.' };
    }
    return { ok: true };
  }

  return { ok: false, error: 'Invalid Student ID or password.' };
}

export async function verifyStudentRecoveryCredential(
  studentId: string,
  recoveryPassword: string,
  deps: { client?: SupabaseClient } = {}
): Promise<StudentRecoveryVerifyResult> {
  const client = deps.client ?? supabase;
  const cleanId = studentId.trim().toUpperCase();
  if (!cleanId || !recoveryPassword) {
    return { ok: false, error: 'Invalid Student ID or recovery credential.' };
  }

  let useFallback = false;
  try {
    const { data: fnData, error: fnErr } = await invokeEdgeWithResilience<any>(
      (_signal, headers) =>
        client.functions.invoke('student-auth-manager', {
          body: { action: 'verify_recovery', studentId: cleanId, recoveryPassword },
          headers,
        }),
      { timeoutMs: 12_000, retryable: false, circuitKey: 'student-auth-manager' }
    );
    const obj = fnData as { ok?: boolean; recoveryToken?: string; lockedSeconds?: number; error?: string } | null;
    if (!fnErr && obj?.ok && obj.recoveryToken) {
      return { ok: true, recoveryToken: obj.recoveryToken };
    }
    const inspected = await inspectEdgeInvokeFailure(fnData, fnErr, 'Invalid Student ID or recovery credential.');
    if (!inspected.fallbackAllowed) {
      return {
        ok: false,
        lockedSeconds: typeof obj?.lockedSeconds === 'number' ? obj.lockedSeconds : undefined,
        error: inspected.errorMessage || 'Invalid Student ID or recovery credential.',
      };
    }
    useFallback = true;
  } catch (err) {
    return {
      ok: false,
      error: sanitizeErrorMessage(err, 'Recovery verification service is temporarily unreachable. Please retry.'),
    };
  }

  if (useFallback) {
    const { data: rpcData, error: rpcErr } = await client.rpc('student_verify_recovery_fallback', {
      p_student_code: cleanId,
      p_recovery_password: recoveryPassword,
    });
    if (rpcErr) {
      return {
        ok: false,
        error: isRpcMissingError(rpcErr, 'student_verify_recovery_fallback')
          ? 'Student recovery service is currently unavailable. Please contact your Administrator.'
          : 'Invalid Student ID or recovery credential.',
      };
    }
    const obj = rpcData as { ok?: boolean; recoveryToken?: string; lockedSeconds?: number; error?: string } | null;
    if (!obj?.ok || !obj.recoveryToken) {
      return {
        ok: false,
        lockedSeconds: typeof obj?.lockedSeconds === 'number' ? obj.lockedSeconds : undefined,
        error: obj?.error || 'Invalid Student ID or recovery credential.',
      };
    }
    return { ok: true, recoveryToken: obj.recoveryToken };
  }

  return { ok: false, error: 'Invalid Student ID or recovery credential.' };
}

export async function completeStudentPasswordRecovery(
  studentId: string,
  recoveryToken: string,
  newPassword: string,
  deps: { client?: SupabaseClient } = {}
): Promise<StudentRecoveryCompleteResult> {
  const client = deps.client ?? supabase;
  const cleanId = studentId.trim().toUpperCase();

  let useFallback = false;
  try {
    const { data: fnData, error: fnErr } = await invokeEdgeWithResilience<any>(
      (_signal, headers) =>
        client.functions.invoke('student-auth-manager', {
          body: { action: 'complete_recovery', studentId: cleanId, recoveryToken, newPassword },
          headers,
        }),
      { timeoutMs: 12_000, retryable: false, circuitKey: 'student-auth-manager' }
    );
    const obj = fnData as {
      ok?: boolean;
      error?: string;
      session?: { access_token: string; refresh_token: string } | null;
    } | null;

    if (!fnErr && obj?.ok) {
      if (obj.session) {
        await client.auth.setSession({
          access_token: obj.session.access_token,
          refresh_token: obj.session.refresh_token,
        });
      }
      return { ok: true };
    }

    const inspected = await inspectEdgeInvokeFailure(fnData, fnErr, 'Unable to update student password.');
    if (!inspected.fallbackAllowed) {
      return { ok: false, error: inspected.errorMessage || 'Unable to update student password.' };
    }
    useFallback = true;
  } catch (err) {
    return {
      ok: false,
      error: sanitizeErrorMessage(err, 'Recovery completion service is temporarily unreachable. Please retry.'),
    };
  }

  if (useFallback) {
    const { data: rpcData, error: rpcErr } = await client.rpc('student_complete_recovery_fallback', {
      p_student_code: cleanId,
      p_recovery_token: recoveryToken,
      p_new_password: newPassword,
    });
    if (rpcErr) {
      return { ok: false, error: sanitizeErrorMessage(rpcErr, 'Unable to complete password recovery.') };
    }
    const obj = rpcData as { ok?: boolean; auth_email?: string; error?: string } | null;
    if (!obj?.ok || !obj.auth_email) {
      return { ok: false, error: obj?.error || 'Unable to update student password.' };
    }
    const { error: signInErr } = await client.auth.signInWithPassword({
      email: obj.auth_email,
      password: newPassword,
    });
    if (signInErr) {
      return { ok: false, error: 'Password updated! Please sign in on the Login page with your new password.' };
    }
    return { ok: true };
  }

  return { ok: false, error: 'Unable to update student password.' };
}

/**
 * Generates an immediate, formula-safe one-time CSV download containing Student IDs
 * and temporary initial passwords right after bulk import or credential reissue.
 */
export function downloadStudentCredentialsCsv(
  credentials: IssuedStudentCredential[],
  filenamePrefix = 'student_credentials'
): void {
  const headers = [
    'Student ID',
    'Roll No',
    'Student Name',
    'Course Type',
    'Branch',
    'Class',
    'Academic Year',
    'Semester',
    'Temporary Password',
    'Personal Email',
    'Login Note',
  ];
  const aoa = [
    headers,
    ...credentials.map((c) => [
      sanitizeSpreadsheetCell(c.student_code),
      sanitizeSpreadsheetCell(c.roll_no),
      sanitizeSpreadsheetCell(c.name),
      sanitizeSpreadsheetCell(c.academic_level),
      sanitizeSpreadsheetCell(c.branch),
      sanitizeSpreadsheetCell(c.class_name),
      sanitizeSpreadsheetCell(c.year),
      sanitizeSpreadsheetCell(`Semester ${c.semester}`),
      sanitizeSpreadsheetCell(c.temporary_password),
      sanitizeSpreadsheetCell(c.email ?? ''),
      'Sign in using Student ID and Temporary Password. Personal password required on first login; keep temporary password for recovery.',
    ]),
  ];
  const escapeCsvCell = (val: unknown): string => {
    const str = String(val ?? '');
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const csv = aoa.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8;' });
  const stamp = new Date().toISOString().slice(0, 10);
  triggerBlobDownload(blob, `${filenamePrefix}_${stamp}.csv`);
}
