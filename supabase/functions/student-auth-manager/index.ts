// Supabase Edge Function: student-auth-manager
// Server-side Student ID provisioning, authentication, and salted PBKDF2 recovery:
//   - import_students: Bulk provisions student Auth accounts + profiles + students + recovery hashes (Admin or branch-locked HOD)
//   - reissue_credential: Rotates temporary password + invalidates prior recovery credential (Admin or branch-locked HOD)
//   - login_student: Rate-limited, anti-enumeration Student ID + Password sign-in returning Supabase session tokens
//   - verify_recovery: Constant-time salted PBKDF2 recovery credential check issuing short-lived reset token
//   - complete_recovery: Verifies reset token, updates Supabase Auth password, clears must_change_password, signs in

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.2';

function getCorsHeaders(req?: Request): Record<string, string> {
  const allowedRaw = (Deno.env.get('ALLOWED_ORIGINS') ?? '').trim();
  const origin = (req?.headers.get('Origin') ?? '').trim();
  let allowOrigin = '*';
  const baseHeaders: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
  if (allowedRaw) {
    const allowed = allowedRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    allowOrigin = origin && allowed.includes(origin) ? origin : 'null';
    baseHeaders['Vary'] = 'Origin';
  }
  return { ...baseHeaders, 'Access-Control-Allow-Origin': allowOrigin };
}

const DUMMY_PBKDF2_SALT = '00112233445566778899aabbccddeeff';
const PBKDF2_ITERATIONS = 60000;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const STUDENT_CODE_RE = /^[A-Z0-9-]{3,32}$/;

function buildJsonResponse(body: Record<string, unknown>, status = 200, req?: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getCorsHeaders(req),
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

function sanitizeServerError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String((err as { message?: unknown })?.message ?? '');
  const lower = raw.toLowerCase();
  if (lower.includes('already') || lower.includes('23505') || lower.includes('duplicate key')) {
    return 'A student record or credential already exists for this academic scope.';
  }
  if (lower.includes('password') && (lower.includes('weak') || lower.includes('short') || lower.includes('character'))) {
    return 'Password does not meet security requirements.';
  }
  return fallback;
}

function formatPostgrestValue(raw: string): string {
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (/^[A-Za-z0-9@._+-]+$/.test(cleaned)) return cleaned;
  return `"${cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function getClientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || '';
  return fwd.split(',')[0]?.trim().slice(0, 64) || 'unknown';
}

function isStrongPassword(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password must not exceed 128 characters.';
  if (password !== password.trim() || /[\x00-\x1F\x7F]/.test(password)) {
    return 'Password cannot begin/end with spaces or contain control characters.';
  }
  if (!/[A-Z]/.test(password)) return 'Password must include at least one uppercase letter.';
  if (!/[a-z]/.test(password)) return 'Password must include at least one lowercase letter.';
  if (!/[0-9]/.test(password)) return 'Password must include at least one number.';
  if (!/[^A-Za-z0-9\s]/.test(password)) return 'Password must include at least one special character.';
  return null;
}

function generateTempPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digit = '23456789';
  const sym = '@#$%&*!';
  const all = upper + lower + digit + sym;
  const rnd = new Uint8Array(16);
  crypto.getRandomValues(rnd);

  const pick = (pool: string, idx: number) => pool[rnd[idx] % pool.length];
  const chars = [
    pick(upper, 0),
    pick(upper, 1),
    pick(lower, 2),
    pick(lower, 3),
    pick(digit, 4),
    pick(digit, 5),
    pick(sym, 6),
    pick(sym, 7),
    pick(all, 8),
    pick(all, 9),
  ];

  for (let i = chars.length - 1; i > 0; i--) {
    const j = rnd[i] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  const ba = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ba.length !== bb.length || ba.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

async function derivePbkdf2Hash(secret: string, saltHex: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: fromHex(saltHex),
      iterations,
      hash: 'SHA-256',
    },
    key,
    256
  );
  return `pbkdf2_sha256$${iterations}$${saltHex.toLowerCase()}$${toHex(new Uint8Array(bits))}`;
}

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return toHex(new Uint8Array(digest));
}

function parseSemNumber(raw: unknown): number | null {
  const cleaned = String(raw ?? '').trim().toLowerCase();
  const match = /^(?:sem(?:ester)?[\s_-]*)?0*([1-8])$/.exec(cleaned);
  return match ? Number(match[1]) : null;
}

async function verifyCallerJwtUser(supabaseAdmin: any, req: Request, anonKey: string) {
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token || token === anonKey) return null;

  const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !user) return null;

  const { data: prof } = await supabaseAdmin
    .from('profiles')
    .select('id, email, role, account_status')
    .eq('id', user.id)
    .maybeSingle();

  if (!prof) return null;
  return {
    id: user.id as string,
    email: String(prof.email ?? user.email ?? '').trim().toLowerCase(),
    role: String(prof.role ?? '').trim().toUpperCase(),
    accountStatus: String(prof.account_status ?? 'ACTIVE').trim().toUpperCase(),
  };
}

async function resolveHodScope(supabaseAdmin: any, caller: { id: string; email: string }) {
  const hodOrFilter = caller.email
    ? `user_id.eq.${formatPostgrestValue(caller.id)},email.ilike.${formatPostgrestValue(caller.email)}`
    : `user_id.eq.${formatPostgrestValue(caller.id)}`;
  const { data: hodRow } = await supabaseAdmin
    .from('hods')
    .select('id, branch_id, academic_level, department, account_status')
    .or(hodOrFilter)
    .limit(1)
    .maybeSingle();

  if (!hodRow || String(hodRow.account_status ?? 'ACTIVE').trim().toUpperCase() === 'DISABLED') {
    return null;
  }

  let branchId = (hodRow.branch_id as string | null) ?? null;
  let academicLevel = String(hodRow.academic_level ?? '').trim().toUpperCase();
  let branchName = String(hodRow.department ?? '').trim();

  if (branchId) {
    const { data: b } = await supabaseAdmin
      .from('branches')
      .select('id, branch_name, academic_level, status')
      .eq('id', branchId)
      .maybeSingle();
    if (!b || b.status !== 'ACTIVE') return null;
    branchName = String(b.branch_name).trim();
    academicLevel = String(b.academic_level).trim().toUpperCase();
  } else if (branchName && (academicLevel === 'DIPLOMA' || academicLevel === 'DEGREE')) {
    const { data: b } = await supabaseAdmin
      .from('branches')
      .select('id, branch_name, academic_level')
      .eq('academic_level', academicLevel)
      .ilike('branch_name', branchName)
      .maybeSingle();
    if (b) {
      branchId = b.id;
      branchName = String(b.branch_name).trim();
    }
  }

  if (!branchId || (academicLevel !== 'DIPLOMA' && academicLevel !== 'DEGREE')) {
    return null;
  }
  return { hodId: hodRow.id as string, branchId, academicLevel, branchName };
}

async function verifyRecoverySecret(
  supabaseAdmin: any,
  candidateSecret: string,
  storedHash: string
): Promise<boolean> {
  if (storedHash.startsWith('pbkdf2_sha256$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return false;
    const iterations = Number.parseInt(parts[1], 10);
    const saltHex = parts[2];
    if (!Number.isFinite(iterations) || iterations < 10000 || saltHex.length < 16) return false;
    const computed = await derivePbkdf2Hash(candidateSecret, saltHex, iterations);
    return constantTimeEqual(computed, storedHash);
  }
  const { data, error } = await supabaseAdmin.rpc('student_verify_recovery_hash_internal', {
    p_secret: candidateSecret,
    p_stored: storedHash,
  });
  return !error && data === true;
}

Deno.serve(async (req: Request) => {
  const jsonResponse = (body: Record<string, unknown>, status = 200) => buildJsonResponse(body, status, req);

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Server environment is missing Supabase credentials.' }, 500);
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request payload.' }, 400);
  }

  const action = String(payload.action ?? '');
  const clientIp = getClientIp(req);

  // ============================================================================
  // ACTION 1: BULK MULTI-SHEET STUDENT IMPORT (ADMIN or BRANCH-LOCKED HOD)
  // ============================================================================
  if (action === 'import_students') {
    const caller = await verifyCallerJwtUser(supabaseAdmin, req, anonKey);
    if (!caller || caller.accountStatus === 'DISABLED' || !['ADMIN', 'HOD'].includes(caller.role)) {
      return jsonResponse({ error: 'Forbidden: active HOD or Administrator role is required.' }, 403);
    }

    const courseType = String(payload.courseType ?? '').trim().toUpperCase();
    if (courseType !== 'DIPLOMA' && courseType !== 'DEGREE') {
      return jsonResponse({ error: 'Course Type must be DIPLOMA or DEGREE.' }, 400);
    }

    const inputRows = Array.isArray(payload.rows) ? (payload.rows as Record<string, unknown>[]) : [];
    if (inputRows.length === 0) {
      return jsonResponse({ error: 'No student rows provided for import.' }, 400);
    }
    if (inputRows.length > 200) {
      return jsonResponse({ error: 'Chunk limit exceeded: submit at most 200 rows per batch.' }, 400);
    }

    let hodScope: { hodId: string; branchId: string; academicLevel: string; branchName: string } | null = null;
    if (caller.role === 'HOD') {
      hodScope = await resolveHodScope(supabaseAdmin, caller);
      if (!hodScope) {
        return jsonResponse({ error: 'Your HOD profile lacks a valid active branch assignment.' }, 403);
      }
      if (hodScope.academicLevel !== courseType) {
        return jsonResponse(
          { error: `Branch isolation: HOD is assigned to ${hodScope.academicLevel} and cannot import ${courseType} records.` },
          403
        );
      }
    }

    const [{ data: activeBranches }, { data: activeSemesters }] = await Promise.all([
      supabaseAdmin
        .from('branches')
        .select('id, branch_name, academic_level, status')
        .eq('academic_level', courseType)
        .eq('status', 'ACTIVE'),
      supabaseAdmin
        .from('semesters')
        .select('id, semester_number, semester_code, academic_year, academic_levels, status')
        .eq('status', 'ACTIVE'),
    ]);

    const branchByName = new Map<string, { id: string; branch_name: string }>();
    for (const b of activeBranches ?? []) {
      branchByName.set(String(b.branch_name).trim().toLowerCase(), {
        id: String(b.id),
        branch_name: String(b.branch_name).trim(),
      });
    }

    const semByNum = new Map<number, { id: string; semester_code: string; academic_year: string; academic_levels: string[] }>();
    for (const s of activeSemesters ?? []) {
      semByNum.set(Number(s.semester_number), {
        id: String(s.id),
        semester_code: String(s.semester_code),
        academic_year: String(s.academic_year),
        academic_levels: Array.isArray(s.academic_levels)
          ? s.academic_levels.map((l: unknown) => String(l).trim().toUpperCase())
          : Number(s.semester_number) >= 7
          ? ['DEGREE']
          : ['DIPLOMA', 'DEGREE'],
      });
    }

    const results: Record<string, unknown>[] = [];
    const issuedCredentials: Record<string, unknown>[] = [];
    let imported = 0;
    let skipped = 0;
    let failed = 0;

    for (const raw of inputRows) {
      const rollNo = String(raw.roll_no ?? '').trim().slice(0, 50);
      const name = String(raw.name ?? '').trim().slice(0, 100);
      const branchNameRaw = String(raw.branch_name ?? raw.branch ?? '').trim();
      const className = String(raw.class_name ?? '').trim().slice(0, 30);
      const semRaw = String(raw.semester ?? '').trim();
      const personalEmail = raw.email ? String(raw.email).trim().toLowerCase() : null;

      if (!rollNo || !name || !branchNameRaw || !className || !semRaw) {
        failed++;
        results.push({ roll_no: rollNo, name, status: 'FAILED', reason: 'Missing required fields.' });
        continue;
      }

      const branchRow = branchByName.get(branchNameRaw.toLowerCase());
      if (!branchRow) {
        failed++;
        results.push({
          roll_no: rollNo,
          name,
          branch: branchNameRaw,
          status: 'FAILED',
          reason: `Active branch "${branchNameRaw}" does not exist under ${courseType}.`,
        });
        continue;
      }

      if (hodScope && branchRow.id !== hodScope.branchId) {
        failed++;
        results.push({
          roll_no: rollNo,
          name,
          branch: branchRow.branch_name,
          status: 'FAILED',
          reason: `Unauthorized branch "${branchRow.branch_name}" for HOD restricted to ${hodScope.branchName}.`,
        });
        continue;
      }

      const semNum = parseSemNumber(semRaw);
      const semRow = semNum ? semByNum.get(semNum) : undefined;
      if (!semNum || !semRow || !semRow.academic_levels.includes(courseType)) {
        failed++;
        results.push({
          roll_no: rollNo,
          name,
          branch: branchRow.branch_name,
          class_name: className,
          semester: semRaw,
          status: 'FAILED',
          reason: `Invalid semester "${semRaw}" for ${courseType}.`,
        });
        continue;
      }

      const { data: existingList } = await supabaseAdmin
        .from('students')
        .select('id, roll_no')
        .eq('branch_id', branchRow.id)
        .eq('semester', semRow.semester_code)
        .ilike('roll_no', rollNo)
        .limit(1);

      if (Array.isArray(existingList) && existingList.length > 0) {
        skipped++;
        results.push({
          roll_no: rollNo,
          name,
          branch: branchRow.branch_name,
          class_name: className,
          semester: semRow.semester_code,
          status: 'SKIPPED',
          reason: 'Student already exists in this Course Type, Branch, and Semester.',
        });
        continue;
      }

      const { data: genCodeData, error: codeErr } = await supabaseAdmin.rpc('generate_next_student_code', {
        p_academic_level: courseType,
      });
      if (codeErr || !genCodeData) {
        failed++;
        results.push({ roll_no: rollNo, name, status: 'FAILED', reason: 'Failed to generate Student ID.' });
        continue;
      }

      const studentCode = String(genCodeData).trim().toUpperCase();
      const authEmail = `${studentCode.toLowerCase()}@student.amrit.edu.in`;
      const tempPassword = generateTempPassword();
      const saltBytes = new Uint8Array(16);
      crypto.getRandomValues(saltBytes);
      const saltHex = toHex(saltBytes);
      const recoveryHash = await derivePbkdf2Hash(tempPassword, saltHex, PBKDF2_ITERATIONS);

      const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
        email: authEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: {
          role: 'STUDENT',
          name,
          student_code: studentCode,
          must_change_password: true,
        },
      });

      if (authErr || !authData?.user) {
        failed++;
        results.push({
          roll_no: rollNo,
          name,
          status: 'FAILED',
          reason: authErr?.message || 'Unable to provision auth login.',
        });
        continue;
      }

      const uid = authData.user.id;
      try {
        const { error: profErr } = await supabaseAdmin.from('profiles').upsert(
          {
            id: uid,
            email: authEmail,
            role: 'STUDENT',
            account_status: 'ACTIVE',
            must_change_password: true,
          },
          { onConflict: 'id' }
        );
        if (profErr) throw profErr;

        const { data: stuData, error: stuErr } = await supabaseAdmin
          .from('students')
          .insert({
            roll_no: rollNo,
            name,
            email: personalEmail,
            year: semRow.academic_year,
            branch: branchRow.branch_name,
            branch_id: branchRow.id,
            academic_level: courseType,
            semester: semRow.semester_code,
            semester_id: semRow.id,
            class_name: className,
            student_code: studentCode,
            user_id: uid,
            auth_email: authEmail,
            credential_issued_at: new Date().toISOString(),
            credential_issued_by: caller.id,
            recovery_version: 1,
            status: 'ACTIVE',
          })
          .select('id')
          .single();

        if (stuErr || !stuData?.id) throw stuErr || new Error('Student insert failed.');

        const { error: recErr } = await supabaseAdmin.from('student_auth_recovery').insert({
          student_id: stuData.id,
          user_id: uid,
          recovery_salt: saltHex,
          recovery_hash: recoveryHash,
          recovery_algo: 'pbkdf2_sha256_60k',
          recovery_version: 1,
          issued_by: caller.id,
        });
        if (recErr) throw recErr;

        imported++;
        issuedCredentials.push({
          student_id: stuData.id,
          student_code: studentCode,
          roll_no: rollNo,
          name,
          email: personalEmail,
          academic_level: courseType,
          branch: branchRow.branch_name,
          class_name: className,
          year: semRow.academic_year,
          semester: semRow.semester_code,
          temporary_password: tempPassword,
        });
        results.push({
          roll_no: rollNo,
          name,
          student_code: studentCode,
          branch: branchRow.branch_name,
          class_name: className,
          semester: semRow.semester_code,
          status: 'IMPORTED',
        });
      } catch (dbErr) {
        await supabaseAdmin.auth.admin.deleteUser(uid).catch(() => {});
        failed++;
        results.push({
          roll_no: rollNo,
          name,
          status: 'FAILED',
          reason: sanitizeServerError(dbErr, 'Database save failed.'),
        });
      }
    }

    return jsonResponse({
      summary: {
        total: inputRows.length,
        imported,
        skipped,
        failed,
      },
      issuedCredentials,
      results,
    });
  }

  // ============================================================================
  // ACTION 2: REISSUE / ISSUE TEMP CREDENTIAL (ADMIN or BRANCH-LOCKED HOD)
  // ============================================================================
  if (action === 'reissue_credential') {
    const caller = await verifyCallerJwtUser(supabaseAdmin, req, anonKey);
    if (!caller || caller.accountStatus === 'DISABLED' || !['ADMIN', 'HOD'].includes(caller.role)) {
      return jsonResponse({ error: 'Forbidden: active HOD or Administrator role is required.' }, 403);
    }

    const studentId = String(payload.studentId ?? '').trim();
    if (!studentId || !SAFE_ID_RE.test(studentId)) {
      return jsonResponse({ error: 'Valid student record ID is required.' }, 400);
    }

    const { data: stu, error: stuErr } = await supabaseAdmin
      .from('students')
      .select('id, roll_no, name, email, year, branch, branch_id, academic_level, semester, class_name, student_code, user_id, auth_email, recovery_version')
      .eq('id', studentId)
      .maybeSingle();

    if (stuErr || !stu) {
      return jsonResponse({ error: 'Student record was not found.' }, 404);
    }

    if (caller.role === 'HOD') {
      const hodScope = await resolveHodScope(supabaseAdmin, caller);
      if (!hodScope) {
        return jsonResponse({ error: 'HOD account lacks an active branch assignment.' }, 403);
      }
      const sameBranchId = stu.branch_id && stu.branch_id === hodScope.branchId;
      const sameLegacy =
        !stu.branch_id &&
        String(stu.branch).trim().toLowerCase() === hodScope.branchName.toLowerCase() &&
        (!stu.academic_level || String(stu.academic_level).toUpperCase() === hodScope.academicLevel);
      if (!sameBranchId && !sameLegacy) {
        return jsonResponse({ error: 'Forbidden: student belongs to another Course Type or Branch.' }, 403);
      }
    }

    const courseLevel = String(stu.academic_level ?? '').toUpperCase() === 'DEGREE' ? 'DEGREE' : 'DIPLOMA';
    let studentCode = String(stu.student_code ?? '').trim().toUpperCase();
    if (!studentCode) {
      const { data: genCode, error: genErr } = await supabaseAdmin.rpc('generate_next_student_code', {
        p_academic_level: courseLevel,
      });
      if (genErr || !genCode) {
        return jsonResponse({ error: 'Unable to allocate unique Student ID.' }, 500);
      }
      studentCode = String(genCode).trim().toUpperCase();
    }

    const authEmail = String(stu.auth_email ?? '').trim().toLowerCase() || `${studentCode.toLowerCase()}@student.amrit.edu.in`;
    const tempPassword = generateTempPassword();
    const saltBytes = new Uint8Array(16);
    crypto.getRandomValues(saltBytes);
    const saltHex = toHex(saltBytes);
    const recoveryHash = await derivePbkdf2Hash(tempPassword, saltHex, PBKDF2_ITERATIONS);
    const nextVersion = Number(stu.recovery_version ?? 0) + 1;

    let userId = stu.user_id as string | null;
    if (!userId) {
      const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email: authEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: {
          role: 'STUDENT',
          name: stu.name,
          student_code: studentCode,
          must_change_password: true,
        },
      });
      if (createErr || !created?.user) {
        return jsonResponse({ error: sanitizeServerError(createErr, 'Unable to create Student Auth account.') }, 500);
      }
      userId = created.user.id;
    } else {
      const { error: updErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
        password: tempPassword,
        email_confirm: true,
        user_metadata: {
          role: 'STUDENT',
          name: stu.name,
          student_code: studentCode,
          must_change_password: true,
        },
      });
      if (updErr) {
        return jsonResponse({ error: sanitizeServerError(updErr, 'Unable to reset Student Auth password.') }, 500);
      }
    }

    const { error: profErr } = await supabaseAdmin.from('profiles').upsert(
      {
        id: userId,
        email: authEmail,
        role: 'STUDENT',
        account_status: 'ACTIVE',
        must_change_password: true,
      },
      { onConflict: 'id' }
    );
    if (profErr) {
      return jsonResponse({ error: 'Unable to update student login profile.' }, 500);
    }

    const nowIso = new Date().toISOString();
    const { error: updStuErr } = await supabaseAdmin
      .from('students')
      .update({
        student_code: studentCode,
        user_id: userId,
        auth_email: authEmail,
        credential_issued_at: nowIso,
        credential_issued_by: caller.id,
        recovery_version: nextVersion,
      })
      .eq('id', stu.id);
    if (updStuErr) {
      return jsonResponse({ error: 'Unable to save updated Student credential metadata.' }, 500);
    }

    const { error: recErr } = await supabaseAdmin.from('student_auth_recovery').upsert(
      {
        student_id: stu.id,
        user_id: userId,
        recovery_salt: saltHex,
        recovery_hash: recoveryHash,
        recovery_algo: 'pbkdf2_sha256_60k',
        recovery_version: nextVersion,
        issued_at: nowIso,
        issued_by: caller.id,
        reset_token_hash: null,
        reset_token_expires_at: null,
        updated_at: nowIso,
      },
      { onConflict: 'student_id' }
    );
    if (recErr) {
      return jsonResponse({ error: 'Unable to persist recovery credential hash.' }, 500);
    }

    return jsonResponse({
      student_id: stu.id,
      student_code: studentCode,
      roll_no: stu.roll_no,
      name: stu.name,
      branch: stu.branch,
      class_name: stu.class_name,
      year: stu.year,
      semester: stu.semester,
      recovery_version: nextVersion,
      temporary_password: tempPassword,
    });
  }

  // ============================================================================
  // ACTION 3: STUDENT ID + PASSWORD LOGIN (ANTI-ENUMERATION & RATE-LIMITED)
  // ============================================================================
  if (action === 'login_student') {
    const studentId = String(payload.studentId ?? '').trim().toUpperCase();
    const password = String(payload.password ?? '');
    if (!studentId || !STUDENT_CODE_RE.test(studentId) || !password || password.length > 128) {
      return jsonResponse({ error: 'Invalid Student ID or password.' }, 401);
    }

    const idBucket = `login:${studentId}`;
    const ipBucket = `login_ip:${clientIp}`;
    const [{ data: lockId }, { data: lockIp }] = await Promise.all([
      supabaseAdmin.rpc('student_auth_rl_check', { p_bucket: idBucket }),
      supabaseAdmin.rpc('student_auth_rl_check', { p_bucket: ipBucket }),
    ]);
    const waitSec = Math.max(Number(lockId ?? 0), Number(lockIp ?? 0));
    if (waitSec > 0) {
      return jsonResponse({ error: `Too many failed attempts. Try again in ${waitSec} seconds.`, lockedSeconds: waitSec }, 429);
    }

    const { data: stu } = await supabaseAdmin
      .from('students')
      .select('id, user_id, auth_email, status')
      .ilike('student_code', studentId)
      .limit(1)
      .maybeSingle();

    if (!stu?.user_id || !stu.auth_email || String(stu.status ?? 'ACTIVE').toUpperCase() !== 'ACTIVE') {
      await derivePbkdf2Hash(password, DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS);
      const [{ data: b1 }, { data: b2 }] = await Promise.all([
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: idBucket, p_threshold: 5 }),
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: ipBucket, p_threshold: 15 }),
      ]);
      const locked = Math.max(Number(b1 ?? 0), Number(b2 ?? 0));
      if (locked > 0) {
        return jsonResponse({ error: `Too many failed attempts. Try again in ${locked} seconds.`, lockedSeconds: locked }, 429);
      }
      return jsonResponse({ error: 'Invalid Student ID or password.' }, 401);
    }

    const { data: prof } = await supabaseAdmin
      .from('profiles')
      .select('role, account_status, must_change_password')
      .eq('id', stu.user_id)
      .maybeSingle();

    if (
      !prof ||
      String(prof.role ?? '').trim().toUpperCase() !== 'STUDENT' ||
      String(prof.account_status ?? 'ACTIVE').trim().toUpperCase() !== 'ACTIVE'
    ) {
      await derivePbkdf2Hash(password, DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS);
      return jsonResponse({ error: 'Invalid Student ID or password.' }, 401);
    }

    const authClient = createClient(supabaseUrl, anonKey || serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: signInData, error: signInErr } = await authClient.auth.signInWithPassword({
      email: stu.auth_email,
      password,
    });

    if (signInErr || !signInData?.session) {
      const [{ data: b1 }, { data: b2 }] = await Promise.all([
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: idBucket, p_threshold: 5 }),
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: ipBucket, p_threshold: 15 }),
      ]);
      const locked = Math.max(Number(b1 ?? 0), Number(b2 ?? 0));
      if (locked > 0) {
        return jsonResponse({ error: `Too many failed attempts. Try again in ${locked} seconds.`, lockedSeconds: locked }, 429);
      }
      return jsonResponse({ error: 'Invalid Student ID or password.' }, 401);
    }

    await supabaseAdmin.rpc('student_auth_rl_clear', { p_bucket: idBucket });
    return jsonResponse({
      ok: true,
      session: {
        access_token: signInData.session.access_token,
        refresh_token: signInData.session.refresh_token,
      },
      role: 'STUDENT',
      mustChangePassword: Boolean(prof.must_change_password),
    });
  }

  // ============================================================================
  // ACTION 4: VERIFY TEMPORARY RECOVERY CREDENTIAL (STEP 1 OF RECOVERY)
  // ============================================================================
  if (action === 'verify_recovery') {
    const studentId = String(payload.studentId ?? '').trim().toUpperCase();
    const recoveryPassword = String(payload.recoveryPassword ?? '');
    if (!studentId || !STUDENT_CODE_RE.test(studentId) || !recoveryPassword || recoveryPassword.length > 128) {
      return jsonResponse({ error: 'Invalid Student ID or recovery credential.' }, 401);
    }

    const idBucket = `recovery:${studentId}`;
    const ipBucket = `recovery_ip:${clientIp}`;
    const [{ data: lockId }, { data: lockIp }] = await Promise.all([
      supabaseAdmin.rpc('student_auth_rl_check', { p_bucket: idBucket }),
      supabaseAdmin.rpc('student_auth_rl_check', { p_bucket: ipBucket }),
    ]);
    const waitSec = Math.max(Number(lockId ?? 0), Number(lockIp ?? 0));
    if (waitSec > 0) {
      return jsonResponse({ error: `Too many recovery attempts. Try again in ${waitSec} seconds.`, lockedSeconds: waitSec }, 429);
    }

    const caller = await verifyCallerJwtUser(supabaseAdmin, req, anonKey);
    const { data: stu } = await supabaseAdmin
      .from('students')
      .select('id, user_id, status')
      .ilike('student_code', studentId)
      .limit(1)
      .maybeSingle();

    if (caller && caller.role === 'STUDENT' && (!stu || stu.user_id !== caller.id)) {
      return jsonResponse({ error: 'You can only recover your own student account.' }, 403);
    }

    if (!stu?.id || !stu.user_id || String(stu.status ?? 'ACTIVE').toUpperCase() !== 'ACTIVE') {
      await derivePbkdf2Hash(recoveryPassword, DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS);
      await Promise.all([
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: idBucket, p_threshold: 5 }),
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: ipBucket, p_threshold: 15 }),
      ]);
      return jsonResponse({ error: 'Invalid Student ID or recovery credential.' }, 401);
    }

    const [{ data: prof }, { data: rec }] = await Promise.all([
      supabaseAdmin.from('profiles').select('account_status').eq('id', stu.user_id).maybeSingle(),
      supabaseAdmin.from('student_auth_recovery').select('recovery_hash').eq('student_id', stu.id).maybeSingle(),
    ]);

    if (!prof || String(prof.account_status ?? 'ACTIVE').toUpperCase() !== 'ACTIVE' || !rec?.recovery_hash) {
      await derivePbkdf2Hash(recoveryPassword, DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS);
      const [{ data: b1 }, { data: b2 }] = await Promise.all([
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: idBucket, p_threshold: 5 }),
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: ipBucket, p_threshold: 15 }),
      ]);
      const locked = Math.max(Number(b1 ?? 0), Number(b2 ?? 0));
      if (locked > 0) {
        return jsonResponse({ error: `Too many recovery attempts. Locked for ${locked} seconds.`, lockedSeconds: locked }, 429);
      }
      return jsonResponse({ error: 'Invalid Student ID or recovery credential.' }, 401);
    }

    const verified = await verifyRecoverySecret(supabaseAdmin, recoveryPassword, rec.recovery_hash);
    if (!verified) {
      const [{ data: b1 }, { data: b2 }] = await Promise.all([
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: idBucket, p_threshold: 5 }),
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: ipBucket, p_threshold: 15 }),
      ]);
      const locked = Math.max(Number(b1 ?? 0), Number(b2 ?? 0));
      if (locked > 0) {
        return jsonResponse({ error: `Too many recovery attempts. Locked for ${locked} seconds.`, lockedSeconds: locked }, 429);
      }
      return jsonResponse({ error: 'Invalid Student ID or recovery credential.' }, 401);
    }

    const tokenBytes = new Uint8Array(24);
    crypto.getRandomValues(tokenBytes);
    const recoveryToken = toHex(tokenBytes);
    const tokenHash = await sha256Hex(recoveryToken);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await supabaseAdmin
      .from('student_auth_recovery')
      .update({
        reset_token_hash: tokenHash,
        reset_token_expires_at: expiresAt,
        updated_at: new Date().toISOString(),
      })
      .eq('student_id', stu.id);

    await supabaseAdmin.rpc('student_auth_rl_clear', { p_bucket: idBucket });
    return jsonResponse({ ok: true, recoveryToken });
  }

  // ============================================================================
  // ACTION 5: COMPLETE RECOVERY & SET NEW PASSWORD (STEP 2 OF RECOVERY)
  // ============================================================================
  if (action === 'complete_recovery') {
    const studentId = String(payload.studentId ?? '').trim().toUpperCase();
    const recoveryToken = String(payload.recoveryToken ?? '');
    const newPassword = String(payload.newPassword ?? '');

    if (!studentId || !STUDENT_CODE_RE.test(studentId) || !recoveryToken || recoveryToken.length > 128) {
      return jsonResponse({ error: 'Recovery verification expired or invalid.' }, 400);
    }

    const idBucket = `recovery_complete:${studentId}`;
    const ipBucket = `recovery_complete_ip:${clientIp}`;
    const [{ data: lockId }, { data: lockIp }] = await Promise.all([
      supabaseAdmin.rpc('student_auth_rl_check', { p_bucket: idBucket }),
      supabaseAdmin.rpc('student_auth_rl_check', { p_bucket: ipBucket }),
    ]);
    const waitSec = Math.max(Number(lockId ?? 0), Number(lockIp ?? 0));
    if (waitSec > 0) {
      return jsonResponse({ error: `Too many recovery completion attempts. Try again in ${waitSec} seconds.`, lockedSeconds: waitSec }, 429);
    }

    const pwIssue = isStrongPassword(newPassword);
    if (pwIssue) {
      return jsonResponse({ error: pwIssue }, 400);
    }

    const caller = await verifyCallerJwtUser(supabaseAdmin, req, anonKey);
    const { data: stu } = await supabaseAdmin
      .from('students')
      .select('id, user_id, auth_email')
      .ilike('student_code', studentId)
      .limit(1)
      .maybeSingle();

    if (!stu?.id || !stu.user_id || !stu.auth_email) {
      await Promise.all([
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: idBucket, p_threshold: 5 }),
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: ipBucket, p_threshold: 15 }),
      ]);
      return jsonResponse({ error: 'Recovery session expired or invalid.' }, 401);
    }

    if (caller && caller.role === 'STUDENT' && stu.user_id !== caller.id) {
      return jsonResponse({ error: 'You can only update your own student account.' }, 403);
    }

    const { data: rec } = await supabaseAdmin
      .from('student_auth_recovery')
      .select('recovery_hash, reset_token_hash, reset_token_expires_at')
      .eq('student_id', stu.id)
      .maybeSingle();

    const providedTokenHash = await sha256Hex(recoveryToken);
    const notExpired = Boolean(rec?.reset_token_expires_at && new Date(rec.reset_token_expires_at).getTime() > Date.now());
    if (!rec?.reset_token_hash || !notExpired || !constantTimeEqual(providedTokenHash, rec.reset_token_hash)) {
      const [{ data: b1 }, { data: b2 }] = await Promise.all([
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: idBucket, p_threshold: 5 }),
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: ipBucket, p_threshold: 15 }),
      ]);
      const locked = Math.max(Number(b1 ?? 0), Number(b2 ?? 0));
      if (locked > 0) {
        return jsonResponse({ error: `Too many recovery completion attempts. Try again in ${locked} seconds.`, lockedSeconds: locked }, 429);
      }
      return jsonResponse({ error: 'Recovery verification expired or invalid. Verify your temporary password again.' }, 401);
    }

    const sameAsTemp = await verifyRecoverySecret(supabaseAdmin, newPassword, rec.recovery_hash);
    if (sameAsTemp) {
      return jsonResponse(
        { error: 'Please choose a new personal password different from your temporary recovery password.' },
        400
      );
    }

    const { error: updAuthErr } = await supabaseAdmin.auth.admin.updateUserById(stu.user_id, {
      password: newPassword,
      email_confirm: true,
      user_metadata: {
        role: 'STUDENT',
        student_code: studentId,
        must_change_password: false,
      },
    });
    if (updAuthErr) {
      return jsonResponse({ error: sanitizeServerError(updAuthErr, 'Unable to update authentication password.') }, 500);
    }

    await supabaseAdmin
      .from('profiles')
      .update({ must_change_password: false })
      .eq('id', stu.user_id);

    // Keep recovery_hash intact so original temporary password continues working until HOD reissues
    await supabaseAdmin
      .from('student_auth_recovery')
      .update({
        reset_token_hash: null,
        reset_token_expires_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('student_id', stu.id);

    const authClient = createClient(supabaseUrl, anonKey || serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: signInData } = await authClient.auth.signInWithPassword({
      email: stu.auth_email,
      password: newPassword,
    });

    return jsonResponse({
      ok: true,
      session: signInData?.session
        ? {
            access_token: signInData.session.access_token,
            refresh_token: signInData.session.refresh_token,
          }
        : null,
    });
  }

  return jsonResponse({ error: `Unsupported action "${action}".` }, 400);
});
