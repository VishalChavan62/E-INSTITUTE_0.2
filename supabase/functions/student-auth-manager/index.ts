// Supabase Edge Function: student-auth-manager
// Server-side Student ID provisioning, authentication, and salted PBKDF2 recovery:
//   - import_students: Bulk provisions student Auth accounts + profiles + students + recovery hashes (Admin or branch-locked HOD)
//   - reissue_credential: Rotates temporary password + invalidates prior recovery credential (Admin or branch-locked HOD)
//   - login_student: Rate-limited, anti-enumeration Student ID + Password sign-in returning Supabase session tokens
//   - verify_recovery: Constant-time salted PBKDF2 recovery credential check issuing short-lived reset token
//   - complete_recovery: Verifies reset token, updates Supabase Auth password, clears must_change_password, signs in

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.2';

function getCorsHeaders(req?: Request): { headers: Record<string, string>; originAllowed: boolean } {
  const allowedRaw = (Deno.env.get('ALLOWED_ORIGINS') ?? Deno.env.get('SITE_URL') ?? '').trim();
  const origin = (req?.headers.get('Origin') ?? '').trim();
  const baseHeaders: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-idempotency-key',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };

  if (!origin) {
    return { headers: baseHeaders, originAllowed: true };
  }

  if (allowedRaw) {
    const allowed = allowedRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowed.includes(origin)) {
      return { headers: { ...baseHeaders, 'Access-Control-Allow-Origin': origin }, originAllowed: true };
    }
    return { headers: baseHeaders, originAllowed: false };
  }

  const isTrustedDefaultOrigin =
    /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  if (isTrustedDefaultOrigin) {
    return { headers: { ...baseHeaders, 'Access-Control-Allow-Origin': origin }, originAllowed: true };
  }
  return { headers: baseHeaders, originAllowed: false };
}

const DUMMY_PBKDF2_SALT = '00112233445566778899aabbccddeeff';
const PBKDF2_ITERATIONS_BULK = 210000;
const PBKDF2_ITERATIONS_SINGLE = 600000;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const STUDENT_CODE_RE = /^[A-Z0-9-]{3,32}$/;

function buildJsonResponse(
  body: Record<string, unknown>,
  status = 200,
  req?: Request,
  extraHeaders?: Record<string, string>
): Response {
  const { headers } = getCorsHeaders(req);
  const autoRetryAfter =
    status === 429 && typeof body.lockedSeconds === 'number' && body.lockedSeconds > 0
      ? { 'Retry-After': String(Math.max(1, Math.ceil(body.lockedSeconds))) }
      : status === 429
        ? { 'Retry-After': '60' }
        : {};
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      ...autoRetryAfter,
      ...(extraHeaders ?? {}),
    },
  });
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

async function revokeUserSessions(supabaseAdmin: any, userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  try {
    await supabaseAdmin.auth.admin.signOut(userId, 'global');
  } catch {
    // Continue to RPC cleanup
  }
  try {
    await supabaseAdmin.rpc('admin_revoke_user_sessions', { p_user_id: userId });
  } catch {
    // Non-blocking prior to 036 SQL execution
  }
}

async function checkRateLimitsFailClosed(
  supabaseAdmin: any,
  buckets: string[]
): Promise<{ waitSec: number; unavailable: boolean }> {
  try {
    const results = await Promise.all(
      buckets.map((bucket) => supabaseAdmin.rpc('student_auth_rl_check', { p_bucket: bucket }))
    );
    let maxWait = 0;
    for (const r of results) {
      if (r.error) return { waitSec: 0, unavailable: true };
      const w = Number(r.data ?? 0);
      if (w > maxWait) maxWait = w;
    }
    return { waitSec: maxWait, unavailable: false };
  } catch {
    return { waitSec: 0, unavailable: true };
  }
}

async function bumpRateLimitsFailClosed(
  supabaseAdmin: any,
  entries: { bucket: string; threshold: number }[]
): Promise<{ lockedSec: number; unavailable: boolean }> {
  try {
    const results = await Promise.all(
      entries.map((e) =>
        supabaseAdmin.rpc('student_auth_rl_bump', { p_bucket: e.bucket, p_threshold: e.threshold })
      )
    );
    let maxLocked = 0;
    for (const r of results) {
      if (r.error) return { lockedSec: 0, unavailable: true };
      const l = Number(r.data ?? 0);
      if (l > maxLocked) maxLocked = l;
    }
    return { lockedSec: maxLocked, unavailable: false };
  } catch {
    return { lockedSec: 0, unavailable: true };
  }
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
  const platformIp = req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip');
  if (platformIp && platformIp.trim()) return platformIp.trim().slice(0, 64);
  const fwd = req.headers.get('x-forwarded-for') || '';
  return fwd.split(',')[0]?.trim().slice(0, 64) || 'unknown';
}

const COMMON_WEAK_PASSWORDS = new Set([
  'password', 'password1', 'password123', 'password@123', 'admin123', 'admin@123',
  'qwerty123', 'qwerty@123', 'welcome123', 'welcome@123', 'student123', 'student@123',
  'pass@1234', 'test@1234', '12345678', '123456789', 'abc@12345',
]);

function isStrongPassword(password: string, studentCode?: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password must not exceed 128 characters.';
  if (password !== password.trim() || /[\x00-\x1F\x7F]/.test(password)) {
    return 'Password cannot begin/end with spaces or contain control characters.';
  }
  const lower = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) return 'Choose a less common, stronger password.';
  if (studentCode && studentCode.trim().length >= 3 && lower.includes(studentCode.trim().toLowerCase())) {
    return 'Password must not contain your Student ID.';
  }
  if (!/[A-Z]/.test(password)) return 'Password must include at least one uppercase letter.';
  if (!/[a-z]/.test(password)) return 'Password must include at least one lowercase letter.';
  if (!/[0-9]/.test(password)) return 'Password must include at least one number.';
  if (!/[^A-Za-z0-9\s]/.test(password)) return 'Password must include at least one special character.';
  return null;
}

function pickUniformIndex(modulo: number): number {
  const maxValid = Math.floor(0xffffffff / modulo) * modulo;
  const buf = new Uint32Array(1);
  let val = 0;
  do {
    crypto.getRandomValues(buf);
    val = buf[0];
  } while (val >= maxValid);
  return val % modulo;
}

function generateTempPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digit = '23456789';
  const sym = '@#$%&*!';
  const all = upper + lower + digit + sym;

  const pick = (pool: string) => pool[pickUniformIndex(pool.length)];
  const chars = [
    pick(upper),
    pick(upper),
    pick(lower),
    pick(lower),
    pick(digit),
    pick(digit),
    pick(sym),
    pick(sym),
    pick(all),
    pick(all),
    pick(all),
    pick(all),
  ];

  for (let i = chars.length - 1; i > 0; i--) {
    const j = pickUniformIndex(i + 1);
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

async function derivePbkdf2Hash(secret: string, saltHex: string, iterations = PBKDF2_ITERATIONS_BULK): Promise<string> {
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

const STUDENT_BRANCH_ALIASES: Record<string, string> = {
  comp: 'computer',
  co: 'computer',
  cse: 'computer',
  civil: 'civil',
  ce: 'civil',
  mech: 'mechanical',
  me: 'mechanical',
  if: 'if',
  aiml: 'aiml',
  'ai&ml': 'aiml',
  'cs-iot': 'cs-iot',
  csiot: 'cs-iot',
  extc: 'extc',
  desh: 'desh',
};

const FIRST_YEAR_ALIASES = new Set([
  'fy', '1', '1st', '1st yr', '1st year', 'first', 'first year', 'first-year',
  'year 1', 'year-1', 'fe', 'f.e.', 'f.y.', 'fy diploma', 'fy degree',
]);

function parseIsFirstYear(raw: unknown): boolean {
  return FIRST_YEAR_ALIASES.has(String(raw ?? '').trim().toLowerCase());
}

interface ResolvedHodScope {
  hodId: string;
  isGroupHod: boolean;
  firstYearOnly: boolean;
  maxSemester: number | null;
  branchId: string | null;
  academicLevel: string | null;
  branchName: string;
  allowedBranches: Array<{ id: string; branch_name: string; academic_level: string; branch_code: string | null }>;
  allowedBranchIds: Set<string>;
}

async function resolveHodScope(supabaseAdmin: any, caller: { id: string; email: string }): Promise<ResolvedHodScope | null> {
  const hodOrFilter = caller.email
    ? `user_id.eq.${formatPostgrestValue(caller.id)},email.ilike.${formatPostgrestValue(caller.email)}`
    : `user_id.eq.${formatPostgrestValue(caller.id)}`;
  const { data: hodRow } = await supabaseAdmin
    .from('hods')
    .select('id, branch_id, academic_level, department, account_status')
    .or(hodOrFilter)
    .limit(1)
    .maybeSingle();

  if (!hodRow || ['DISABLED', 'INACTIVE'].includes(String(hodRow.account_status ?? 'ACTIVE').trim().toUpperCase())) {
    return null;
  }

  let branchId = (hodRow.branch_id as string | null) ?? null;
  let academicLevel = String(hodRow.academic_level ?? '').trim().toUpperCase();
  let branchName = String(hodRow.department ?? '').trim();

  if (branchId) {
    const { data: b } = await supabaseAdmin
      .from('branches')
      .select('id, branch_name, academic_level, branch_code, status')
      .eq('id', branchId)
      .maybeSingle();
    if (!b || b.status !== 'ACTIVE') return null;
    branchName = String(b.branch_name).trim();
    academicLevel = String(b.academic_level).trim().toUpperCase();
    return {
      hodId: hodRow.id as string,
      isGroupHod: false,
      firstYearOnly: false,
      maxSemester: null,
      branchId: String(b.id),
      academicLevel,
      branchName,
      allowedBranches: [
        { id: String(b.id), branch_name: branchName, academic_level: academicLevel, branch_code: b.branch_code ? String(b.branch_code) : null },
      ],
      allowedBranchIds: new Set([String(b.id)]),
    };
  }

  const { data: groupLinks } = await supabaseAdmin
    .from('hod_department_groups')
    .select('group_id, assigned_at')
    .eq('hod_id', hodRow.id)
    .eq('is_active', true)
    .order('assigned_at', { ascending: true });
  const groupIds = (groupLinks ?? []).map((g: { group_id?: string | null }) => g.group_id).filter(Boolean) as string[];
  if (groupIds.length > 0) {
    const { data: activeGroups } = await supabaseAdmin
      .from('department_groups')
      .select('id, group_code, first_year_only, max_semester, status')
      .in('id', groupIds)
      .eq('status', 'ACTIVE');
    const activeGroupIds = (activeGroups ?? []).map((g: { id: string }) => g.id);
    if (activeGroupIds.length > 0) {
      const { data: dgbRows } = await supabaseAdmin
        .from('department_group_branches')
        .select('branch_id')
        .in('group_id', activeGroupIds);
      const bIds = Array.from(new Set((dgbRows ?? []).map((r: { branch_id?: string | null }) => r.branch_id).filter(Boolean))) as string[];
      if (bIds.length > 0) {
        const { data: brRows } = await supabaseAdmin
          .from('branches')
          .select('id, branch_name, academic_level, branch_code, status')
          .in('id', bIds)
          .eq('status', 'ACTIVE');
        const allowedBranches = (brRows ?? []).map((b: any) => ({
          id: String(b.id),
          branch_name: String(b.branch_name).trim(),
          academic_level: String(b.academic_level).trim().toUpperCase(),
          branch_code: b.branch_code ? String(b.branch_code) : null,
        }));
        if (allowedBranches.length > 0) {
          const firstYearOnly = (activeGroups ?? []).some((g: any) => Boolean(g.first_year_only));
          const maxSemVals = (activeGroups ?? [])
            .map((g: any) => Number(g.max_semester))
            .filter((n: number) => Number.isFinite(n) && n > 0);
          return {
            hodId: hodRow.id as string,
            isGroupHod: true,
            firstYearOnly,
            maxSemester: maxSemVals.length > 0 ? Math.min(...maxSemVals) : firstYearOnly ? 2 : null,
            branchId: null,
            academicLevel: null,
            branchName: String(activeGroups?.[0]?.group_code ?? branchName ?? 'DESH').trim(),
            allowedBranches,
            allowedBranchIds: new Set(allowedBranches.map((b: any) => b.id)),
          };
        }
      }
    }
  }

  if (branchName && (academicLevel === 'DIPLOMA' || academicLevel === 'DEGREE')) {
    const { data: b } = await supabaseAdmin
      .from('branches')
      .select('id, branch_name, academic_level, branch_code')
      .eq('academic_level', academicLevel)
      .ilike('branch_name', branchName)
      .maybeSingle();
    if (b) {
      branchId = b.id;
      branchName = String(b.branch_name).trim();
      return {
        hodId: hodRow.id as string,
        isGroupHod: false,
        firstYearOnly: false,
        maxSemester: null,
        branchId: String(b.id),
        academicLevel,
        branchName,
        allowedBranches: [
          { id: String(b.id), branch_name: branchName, academic_level: academicLevel, branch_code: b.branch_code ? String(b.branch_code) : null },
        ],
        allowedBranchIds: new Set([String(b.id)]),
      };
    }
  }

  return null;
}

async function verifyRecoverySecret(
  supabaseAdmin: any,
  candidateSecret: string,
  storedHash: string
): Promise<boolean> {
  if (!storedHash || storedHash === '__CONSUMED__' || storedHash === 'consumed') {
    return false;
  }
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
    const cors = getCorsHeaders(req);
    return new Response(cors.originAllowed ? 'ok' : 'Origin not allowed', {
      status: cors.originAllowed ? 200 : 403,
      headers: cors.headers,
    });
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
    if (!caller || ['DISABLED', 'INACTIVE'].includes(caller.accountStatus) || !['ADMIN', 'HOD'].includes(caller.role)) {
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

    let hodScope: ResolvedHodScope | null = null;
    if (caller.role === 'HOD') {
      hodScope = await resolveHodScope(supabaseAdmin, caller);
      if (!hodScope) {
        return jsonResponse({ error: 'Your HOD profile lacks a valid active branch assignment.' }, 403);
      }
      if (hodScope.isGroupHod) {
        if (!hodScope.allowedBranches.some((b) => b.academic_level === courseType)) {
          return jsonResponse(
            { error: `Branch isolation: HOD group ${hodScope.branchName} has no active ${courseType} branches.` },
            403
          );
        }
      } else if (hodScope.academicLevel !== courseType) {
        return jsonResponse(
          { error: `Branch isolation: HOD is assigned to ${hodScope.academicLevel} and cannot import ${courseType} records.` },
          403
        );
      }
    }

    const [{ data: activeBranches }, { data: activeSemesters }] = await Promise.all([
      supabaseAdmin
        .from('branches')
        .select('id, branch_name, branch_code, academic_level, status')
        .eq('academic_level', courseType)
        .eq('status', 'ACTIVE'),
      supabaseAdmin
        .from('semesters')
        .select('id, semester_number, semester_code, academic_year, academic_levels, status')
        .eq('status', 'ACTIVE'),
    ]);

    const branchById = new Map<string, { id: string; branch_name: string }>();
    const branchByName = new Map<string, { id: string; branch_name: string }>();
    for (const b of activeBranches ?? []) {
      const entry = { id: String(b.id), branch_name: String(b.branch_name).trim() };
      branchById.set(entry.id, entry);
      branchByName.set(entry.branch_name.toLowerCase(), entry);
      if (b.branch_code) branchByName.set(String(b.branch_code).trim().toLowerCase(), entry);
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

    const idempotencyKey = String(
      req.headers.get('x-idempotency-key') ?? payload.idempotencyKey ?? ''
    )
      .trim()
      .slice(0, 128);

    // Durable idempotency fast-path when migration 039 import_jobs exists
    let importJobId: string | null = null;
    if (idempotencyKey) {
      try {
        const { data: existingJob, error: jobErr } = await supabaseAdmin
          .from('import_jobs')
          .select('id, status, result_payload')
          .eq('actor_id', caller.id)
          .eq('idempotency_key', idempotencyKey)
          .maybeSingle();

        if (!jobErr && existingJob) {
          if (existingJob.status === 'COMPLETED' && existingJob.result_payload) {
            return jsonResponse(existingJob.result_payload as Record<string, unknown>);
          }
          if (existingJob.status === 'RUNNING') {
            return jsonResponse(
              { error: 'An identical student import batch is currently in progress. Please wait.' },
              409
            );
          }
        }

        if (!jobErr) {
          const { data: insertedJob, error: insJobErr } = await supabaseAdmin
            .from('import_jobs')
            .insert({
              idempotency_key: idempotencyKey,
              actor_id: caller.id,
              actor_role: caller.role,
              course_type: courseType,
              branch_id: hodScope?.branchId ?? null,
              total_rows: inputRows.length,
              status: 'RUNNING',
            })
            .select('id')
            .maybeSingle();

          if (insJobErr && (insJobErr.code === '23505' || String(insJobErr.message ?? '').toLowerCase().includes('duplicate'))) {
            const { data: racedJob } = await supabaseAdmin
              .from('import_jobs')
              .select('id, status, result_payload')
              .eq('actor_id', caller.id)
              .eq('idempotency_key', idempotencyKey)
              .maybeSingle();
            if (racedJob?.status === 'COMPLETED' && racedJob.result_payload) {
              return jsonResponse(racedJob.result_payload as Record<string, unknown>);
            }
            if (racedJob?.status === 'RUNNING') {
              return jsonResponse(
                { error: 'An identical student import batch is currently in progress. Please wait.' },
                409
              );
            }
          } else {
            importJobId = insertedJob?.id ? String(insertedJob.id) : null;
          }
        }
      } catch {
        // Gracefully skip queue tracking prior to migration 039
      }
    }

    const slotResults: Array<Record<string, unknown>> = new Array(inputRows.length);
    const slotCredentials: Array<Record<string, unknown> | null> = new Array(inputRows.length).fill(null);
    const slotQueueRows: Array<{
      index: number;
      rollNo: string;
      name: string;
      studentId: string | null;
      studentCode: string | null;
      status: 'IMPORTED' | 'SKIPPED' | 'FAILED';
      reason: string | null;
    }> = new Array(inputRows.length);

    let nextIndex = 0;
    const CONCURRENCY = Math.min(5, inputRows.length);

    const processRow = async (idx: number) => {
      const raw = inputRows[idx] ?? {};
      const rollNo = String(raw.roll_no ?? '').trim().slice(0, 50);
      const name = String(raw.name ?? '').trim().slice(0, 100);
      const branchIdRaw = raw.branch_id ? String(raw.branch_id).trim() : '';
      const branchNameRaw = String(raw.branch_name ?? raw.branch ?? '').trim();
      const className = String(raw.class_name ?? '').trim().slice(0, 30);
      const semRaw = String(raw.semester ?? '').trim();
      const personalEmail = raw.email ? String(raw.email).trim().toLowerCase() : null;

      if (!rollNo || !name || (!branchNameRaw && !branchIdRaw) || !className || !semRaw) {
        const reason = 'Missing required fields.';
        slotResults[idx] = { roll_no: rollNo, name, status: 'FAILED', reason };
        slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
        return;
      }

      const aliasTarget = STUDENT_BRANCH_ALIASES[branchNameRaw.toLowerCase()];
      let branchRow: { id: string; branch_name: string } | undefined;
      if (branchIdRaw) {
        branchRow = branchById.get(branchIdRaw);
        if (!branchRow) {
          const reason = `Active branch ID "${branchIdRaw}" does not exist under ${courseType}.`;
          slotResults[idx] = { roll_no: rollNo, name, branch: branchNameRaw || branchIdRaw, status: 'FAILED', reason };
          slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
          return;
        }
      } else {
        branchRow =
          branchByName.get(branchNameRaw.toLowerCase()) ??
          (aliasTarget ? branchByName.get(aliasTarget) : undefined);
      }
      if (!branchRow) {
        const reason = `Active branch "${branchNameRaw || branchIdRaw}" does not exist under ${courseType}.`;
        slotResults[idx] = { roll_no: rollNo, name, branch: branchNameRaw, status: 'FAILED', reason };
        slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
        return;
      }

      if (hodScope && !hodScope.allowedBranchIds.has(branchRow.id)) {
        const reason = `Unauthorized branch "${branchRow.branch_name}" for HOD restricted to ${hodScope.branchName}.`;
        slotResults[idx] = { roll_no: rollNo, name, branch: branchRow.branch_name, status: 'FAILED', reason };
        slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
        return;
      }

      const semNum = parseSemNumber(semRaw);
      const semRow = semNum ? semByNum.get(semNum) : undefined;
      if (!semNum || !semRow || !semRow.academic_levels.includes(courseType)) {
        const reason = `Invalid semester "${semRaw}" for ${courseType}.`;
        slotResults[idx] = { roll_no: rollNo, name, branch: branchRow.branch_name, class_name: className, semester: semRaw, status: 'FAILED', reason };
        slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
        return;
      }

      if (hodScope?.firstYearOnly && semNum > (hodScope.maxSemester ?? 2)) {
        const reason = `DESH Group HOD can import First Year (Semester 1-${hodScope.maxSemester ?? 2}) students only.`;
        slotResults[idx] = { roll_no: rollNo, name, branch: branchRow.branch_name, class_name: className, semester: semRaw, status: 'FAILED', reason };
        slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
        return;
      }

      let { data: existingList } = await supabaseAdmin
        .from('students')
        .select('id, roll_no')
        .eq('branch_id', branchRow.id)
        .eq('semester', semRow.semester_code)
        .ilike('roll_no', escapeLikePattern(rollNo))
        .limit(1);

      if (!Array.isArray(existingList) || existingList.length === 0) {
        const isSingleLevelBranch =
          courseType === 'DIPLOMA' && branchRow.branch_name.toLowerCase() === 'if';
        const legacyQuery = supabaseAdmin
          .from('students')
          .select('id, roll_no')
          .is('branch_id', null)
          .ilike('branch', escapeLikePattern(branchRow.branch_name))
          .eq('semester', semRow.semester_code)
          .ilike('roll_no', escapeLikePattern(rollNo))
          .limit(1);
        const { data: legacyExisting } = isSingleLevelBranch
          ? await legacyQuery
          : await legacyQuery.eq('academic_level', courseType);
        if (Array.isArray(legacyExisting) && legacyExisting.length > 0) {
          existingList = legacyExisting;
        }
      }

      if (Array.isArray(existingList) && existingList.length > 0) {
        const reason = 'Student already exists in this Course Type, Branch, and Semester.';
        slotResults[idx] = {
          roll_no: rollNo,
          name,
          branch: branchRow.branch_name,
          class_name: className,
          semester: semRow.semester_code,
          status: 'SKIPPED',
          reason,
        };
        slotQueueRows[idx] = {
          index: idx,
          rollNo,
          name,
          studentId: String(existingList[0].id),
          studentCode: null,
          status: 'SKIPPED',
          reason,
        };
        return;
      }

      const { data: genCodeData, error: codeErr } = await supabaseAdmin.rpc('generate_next_student_code', {
        p_academic_level: courseType,
      });
      if (codeErr || !genCodeData) {
        const reason = 'Failed to generate Student ID.';
        slotResults[idx] = { roll_no: rollNo, name, status: 'FAILED', reason };
        slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
        return;
      }

      const studentCode = String(genCodeData).trim().toUpperCase();
      const authEmail = `${studentCode.toLowerCase()}@student.amrit.edu.in`;
      const tempPassword = generateTempPassword();
      const saltBytes = new Uint8Array(16);
      crypto.getRandomValues(saltBytes);
      const saltHex = toHex(saltBytes);
      const recoveryHash = await derivePbkdf2Hash(tempPassword, saltHex, PBKDF2_ITERATIONS_BULK);

      const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
        email: authEmail,
        password: tempPassword,
        email_confirm: true,
        app_metadata: { trusted_role: 'STUDENT' },
        user_metadata: {
          role: 'STUDENT',
          name,
          student_code: studentCode,
          must_change_password: true,
        },
      });

      if (authErr || !authData?.user) {
        const reason = sanitizeServerError(authErr, 'Unable to provision auth login.');
        slotResults[idx] = { roll_no: rollNo, name, status: 'FAILED', reason };
        slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
        return;
      }

      const uid = authData.user.id;
      let createdStudentId: string | null = null;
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
        createdStudentId = String(stuData.id);

        const { error: recErr } = await supabaseAdmin.from('student_auth_recovery').insert({
          student_id: stuData.id,
          user_id: uid,
          recovery_salt: saltHex,
          recovery_hash: recoveryHash,
          recovery_algo: 'pbkdf2_sha256_210k',
          recovery_version: 1,
          issued_by: caller.id,
        });
        if (recErr) throw recErr;

        slotCredentials[idx] = {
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
        };
        slotResults[idx] = {
          roll_no: rollNo,
          name,
          student_code: studentCode,
          branch: branchRow.branch_name,
          class_name: className,
          semester: semRow.semester_code,
          status: 'IMPORTED',
        };
        slotQueueRows[idx] = {
          index: idx,
          rollNo,
          name,
          studentId: String(stuData.id),
          studentCode,
          status: 'IMPORTED',
          reason: null,
        };
      } catch (dbErr) {
        if (createdStudentId) {
          try { await supabaseAdmin.from('student_auth_recovery').delete().eq('student_id', createdStudentId); } catch { /* best-effort rollback */ }
          try { await supabaseAdmin.from('students').delete().eq('id', createdStudentId); } catch { /* best-effort rollback */ }
        }
        try { await supabaseAdmin.from('profiles').delete().eq('id', uid); } catch { /* best-effort rollback */ }
        try { await supabaseAdmin.auth.admin.deleteUser(uid); } catch { /* best-effort rollback */ }
        const reason = sanitizeServerError(dbErr, 'Database save failed.');
        slotResults[idx] = { roll_no: rollNo, name, status: 'FAILED', reason };
        slotQueueRows[idx] = { index: idx, rollNo, name, studentId: null, studentCode: null, status: 'FAILED', reason };
      }
    };

    try {
      const workers = Array.from({ length: CONCURRENCY }, async () => {
        while (true) {
          const myIdx = nextIndex++;
          if (myIdx >= inputRows.length) break;
          await processRow(myIdx);
        }
      });
      await Promise.all(workers);
    } catch (workerErr) {
      if (importJobId) {
        try {
          await supabaseAdmin
            .from('import_jobs')
            .update({ status: 'FAILED', completed_at: new Date().toISOString() })
            .eq('id', importJobId);
        } catch {
          // Non-fatal
        }
      }
      return jsonResponse({ error: sanitizeServerError(workerErr, 'Student import batch failed unexpectedly.') }, 500);
    }

    const results = slotResults.filter(Boolean);
    const issuedCredentials = slotCredentials.filter(Boolean) as Record<string, unknown>[];
    let imported = 0;
    let skipped = 0;
    let failed = 0;
    for (const r of slotQueueRows) {
      if (!r) continue;
      if (r.status === 'IMPORTED') imported++;
      else if (r.status === 'SKIPPED') skipped++;
      else failed++;
    }

    const responsePayload = {
      summary: {
        total: inputRows.length,
        imported,
        skipped,
        failed,
      },
      issuedCredentials,
      results,
      jobId: importJobId,
    };

    if (importJobId) {
      try {
        await supabaseAdmin.from('import_job_rows').upsert(
          slotQueueRows
            .filter(Boolean)
            .map((r) => ({
              job_id: importJobId,
              row_index: r.index,
              roll_no: r.rollNo,
              student_name: r.name,
              student_id: r.studentId,
              student_code: r.studentCode,
              status: r.status,
              reason: r.reason,
            })),
          { onConflict: 'job_id,row_index' }
        );
        const persistedPayload = {
          ...responsePayload,
          credentialsRedacted: true,
          issuedCredentials: issuedCredentials.map(({ temporary_password: _pw, ...rest }) => rest),
        };
        await supabaseAdmin
          .from('import_jobs')
          .update({
            imported_count: imported,
            skipped_count: skipped,
            failed_count: failed,
            status: 'COMPLETED',
            result_payload: persistedPayload,
            completed_at: new Date().toISOString(),
          })
          .eq('id', importJobId);
      } catch {
        // Non-fatal
      }
    }

    return jsonResponse(responsePayload);
  }

  // ============================================================================
  // ACTION 2: REISSUE / ISSUE TEMP CREDENTIAL (ADMIN or BRANCH-LOCKED HOD)
  // ============================================================================
  if (action === 'reissue_credential') {
    const caller = await verifyCallerJwtUser(supabaseAdmin, req, anonKey);
    if (!caller || ['DISABLED', 'INACTIVE'].includes(caller.accountStatus) || !['ADMIN', 'HOD'].includes(caller.role)) {
      return jsonResponse({ error: 'Forbidden: active HOD or Administrator role is required.' }, 403);
    }

    const studentId = String(payload.studentId ?? '').trim();
    if (!studentId || !SAFE_ID_RE.test(studentId)) {
      return jsonResponse({ error: 'Valid student record ID is required.' }, 400);
    }

    const { data: stu, error: stuErr } = await supabaseAdmin
      .from('students')
      .select('id, roll_no, name, email, year, branch, branch_id, academic_level, semester, class_name, student_code, user_id, auth_email, recovery_version, status')
      .eq('id', studentId)
      .maybeSingle();

    if (stuErr || !stu) {
      return jsonResponse({ error: 'Student record was not found.' }, 404);
    }

    if (['DISABLED', 'INACTIVE'].includes(String((stu as { status?: string | null }).status ?? 'ACTIVE').trim().toUpperCase())) {
      return jsonResponse({ error: 'Cannot issue credentials for an inactive or disabled student account.' }, 403);
    }

    if (caller.role === 'HOD') {
      const hodScope = await resolveHodScope(supabaseAdmin, caller);
      if (!hodScope) {
        return jsonResponse({ error: 'HOD account lacks an active branch assignment.' }, 403);
      }
      const sameBranchId = stu.branch_id && hodScope.allowedBranchIds.has(String(stu.branch_id));
      const sameLegacy =
        !hodScope.isGroupHod &&
        !stu.branch_id &&
        String(stu.branch).trim().toLowerCase() === hodScope.branchName.toLowerCase() &&
        Boolean(stu.academic_level) &&
        String(stu.academic_level).toUpperCase() === hodScope.academicLevel;
      if (!sameBranchId && !sameLegacy) {
        return jsonResponse({ error: 'Forbidden: student belongs to another Course Type or Branch.' }, 403);
      }
      if (hodScope.firstYearOnly) {
        const stuSemNum = parseSemNumber(String(stu.semester ?? ''));
        const stuYearRaw = String(stu.year ?? '').trim();
        const yearAllowed = Boolean(stuYearRaw) && parseIsFirstYear(stuYearRaw);
        if (!stuSemNum || stuSemNum > (hodScope.maxSemester ?? 2) || !yearAllowed) {
          return jsonResponse({ error: 'Forbidden: DESH Group HOD can manage First Year (Sem 1-2) students only.' }, 403);
        }
      }
    }

    let resolvedAcademicLevel = String(stu.academic_level ?? '').trim().toUpperCase();
    if (!resolvedAcademicLevel && stu.branch_id) {
      const { data: brLevelRow } = await supabaseAdmin
        .from('branches')
        .select('academic_level')
        .eq('id', stu.branch_id)
        .maybeSingle();
      resolvedAcademicLevel = String(brLevelRow?.academic_level ?? '').trim().toUpperCase();
    }
    if (resolvedAcademicLevel !== 'DIPLOMA' && resolvedAcademicLevel !== 'DEGREE') {
      return jsonResponse({ error: 'Student academic level (Diploma/Degree) must be assigned before issuing credentials.' }, 400);
    }
    const courseLevel = resolvedAcademicLevel;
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
    const recoveryHash = await derivePbkdf2Hash(tempPassword, saltHex, PBKDF2_ITERATIONS_SINGLE);
    const nextVersion = Number(stu.recovery_version ?? 0) + 1;

    let userId = stu.user_id as string | null;
    let createdNewAuthUser = false;
    if (!userId) {
      const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email: authEmail,
        password: tempPassword,
        email_confirm: true,
        app_metadata: { trusted_role: 'STUDENT' },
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
      createdNewAuthUser = true;
    } else {
      let existingReissueMeta: Record<string, unknown> = {};
      try {
        const { data: authLookup } = await supabaseAdmin.auth.admin.getUserById(userId);
        if (authLookup?.user?.user_metadata && typeof authLookup.user.user_metadata === 'object') {
          existingReissueMeta = authLookup.user.user_metadata as Record<string, unknown>;
        }
      } catch {
        existingReissueMeta = {};
      }
      const { error: updErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
        password: tempPassword,
        email_confirm: true,
        user_metadata: {
          ...existingReissueMeta,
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

    const rollbackCreatedStudentAuth = async () => {
      if (!createdNewAuthUser || !userId) return;
      try { await supabaseAdmin.from('profiles').delete().eq('id', userId); } catch { /* best-effort rollback */ }
      try { await supabaseAdmin.auth.admin.deleteUser(userId); } catch { /* best-effort rollback */ }
    };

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
      await rollbackCreatedStudentAuth();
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
      await rollbackCreatedStudentAuth();
      return jsonResponse({ error: 'Unable to save updated Student credential metadata.' }, 500);
    }

    const { error: recErr } = await supabaseAdmin.from('student_auth_recovery').upsert(
      {
        student_id: stu.id,
        user_id: userId,
        recovery_salt: saltHex,
        recovery_hash: recoveryHash,
        recovery_algo: 'pbkdf2_sha256_600k',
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

    await revokeUserSessions(supabaseAdmin, userId);

    return jsonResponse({
      student_id: stu.id,
      student_code: studentCode,
      roll_no: stu.roll_no,
      name: stu.name,
      branch: stu.branch,
      academic_level: stu.academic_level ?? null,
      email: stu.email ?? null,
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
    const rlPre = await checkRateLimitsFailClosed(supabaseAdmin, [idBucket, ipBucket]);
    if (rlPre.unavailable) {
      return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
    }
    if (rlPre.waitSec > 0) {
      return jsonResponse({ error: `Too many failed attempts. Try again in ${rlPre.waitSec} seconds.`, lockedSeconds: rlPre.waitSec }, 429);
    }

    const { data: stu } = await supabaseAdmin
      .from('students')
      .select('id, user_id, auth_email, status')
      .ilike('student_code', studentId)
      .limit(1)
      .maybeSingle();

    if (!stu?.user_id || !stu.auth_email || String(stu.status ?? 'ACTIVE').toUpperCase() !== 'ACTIVE') {
      await derivePbkdf2Hash(password, DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS_BULK);
      const rlBump = await bumpRateLimitsFailClosed(supabaseAdmin, [
        { bucket: idBucket, threshold: 5 },
        { bucket: ipBucket, threshold: 300 },
      ]);
      if (rlBump.unavailable) {
        return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
      }
      if (rlBump.lockedSec > 0) {
        return jsonResponse({ error: `Too many failed attempts. Try again in ${rlBump.lockedSec} seconds.`, lockedSeconds: rlBump.lockedSec }, 429);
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
      await derivePbkdf2Hash(password, DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS_BULK);
      const rlBump = await bumpRateLimitsFailClosed(supabaseAdmin, [
        { bucket: idBucket, threshold: 5 },
        { bucket: ipBucket, threshold: 300 },
      ]);
      if (rlBump.unavailable) {
        return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
      }
      if (rlBump.lockedSec > 0) {
        return jsonResponse({ error: `Too many failed attempts. Try again in ${rlBump.lockedSec} seconds.`, lockedSeconds: rlBump.lockedSec }, 429);
      }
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
      const rlBump = await bumpRateLimitsFailClosed(supabaseAdmin, [
        { bucket: idBucket, threshold: 5 },
        { bucket: ipBucket, threshold: 300 },
      ]);
      if (rlBump.unavailable) {
        return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
      }
      if (rlBump.lockedSec > 0) {
        return jsonResponse({ error: `Too many failed attempts. Try again in ${rlBump.lockedSec} seconds.`, lockedSeconds: rlBump.lockedSec }, 429);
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
    const rlPre = await checkRateLimitsFailClosed(supabaseAdmin, [idBucket, ipBucket]);
    if (rlPre.unavailable) {
      return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
    }
    if (rlPre.waitSec > 0) {
      return jsonResponse({ error: `Too many recovery attempts. Try again in ${rlPre.waitSec} seconds.`, lockedSeconds: rlPre.waitSec }, 429);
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
      await derivePbkdf2Hash(recoveryPassword, DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS_BULK);
      const rlBump = await bumpRateLimitsFailClosed(supabaseAdmin, [
        { bucket: idBucket, threshold: 5 },
        { bucket: ipBucket, threshold: 300 },
      ]);
      if (rlBump.unavailable) {
        return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
      }
      if (rlBump.lockedSec > 0) {
        return jsonResponse({ error: `Too many recovery attempts. Locked for ${rlBump.lockedSec} seconds.`, lockedSeconds: rlBump.lockedSec }, 429);
      }
      return jsonResponse({ error: 'Invalid Student ID or recovery credential.' }, 401);
    }

    const [{ data: prof }, { data: rec }] = await Promise.all([
      supabaseAdmin.from('profiles').select('account_status').eq('id', stu.user_id).maybeSingle(),
      supabaseAdmin.from('student_auth_recovery').select('recovery_hash').eq('student_id', stu.id).maybeSingle(),
    ]);

    if (
      !prof ||
      String(prof.account_status ?? 'ACTIVE').toUpperCase() !== 'ACTIVE' ||
      !rec?.recovery_hash ||
      rec.recovery_hash === '__CONSUMED__' ||
      rec.recovery_hash === 'consumed'
    ) {
      await derivePbkdf2Hash(recoveryPassword, DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS_BULK);
      const rlBump = await bumpRateLimitsFailClosed(supabaseAdmin, [
        { bucket: idBucket, threshold: 5 },
        { bucket: ipBucket, threshold: 300 },
      ]);
      if (rlBump.unavailable) {
        return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
      }
      if (rlBump.lockedSec > 0) {
        return jsonResponse({ error: `Too many recovery attempts. Locked for ${rlBump.lockedSec} seconds.`, lockedSeconds: rlBump.lockedSec }, 429);
      }
      return jsonResponse({ error: 'Invalid Student ID or recovery credential.' }, 401);
    }

    const verified = await verifyRecoverySecret(supabaseAdmin, recoveryPassword, rec.recovery_hash);
    if (!verified) {
      const rlBump = await bumpRateLimitsFailClosed(supabaseAdmin, [
        { bucket: idBucket, threshold: 5 },
        { bucket: ipBucket, threshold: 300 },
      ]);
      if (rlBump.unavailable) {
        return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
      }
      if (rlBump.lockedSec > 0) {
        return jsonResponse({ error: `Too many recovery attempts. Locked for ${rlBump.lockedSec} seconds.`, lockedSeconds: rlBump.lockedSec }, 429);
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

    if (!studentId || !STUDENT_CODE_RE.test(studentId) || !/^[0-9a-f]{48}$/i.test(recoveryToken)) {
      return jsonResponse({ error: 'Recovery verification expired or invalid.' }, 400);
    }

    const idBucket = `recovery_complete:${studentId}`;
    const ipBucket = `recovery_complete_ip:${clientIp}`;
    const rlPre = await checkRateLimitsFailClosed(supabaseAdmin, [idBucket, ipBucket]);
    if (rlPre.unavailable) {
      return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
    }
    if (rlPre.waitSec > 0) {
      return jsonResponse({ error: `Too many recovery completion attempts. Try again in ${rlPre.waitSec} seconds.`, lockedSeconds: rlPre.waitSec }, 429);
    }

    const pwIssue = isStrongPassword(newPassword, studentId);
    if (pwIssue) {
      return jsonResponse({ error: pwIssue }, 400);
    }

    const caller = await verifyCallerJwtUser(supabaseAdmin, req, anonKey);
    const { data: stu } = await supabaseAdmin
      .from('students')
      .select('id, user_id, auth_email, status')
      .ilike('student_code', studentId)
      .limit(1)
      .maybeSingle();

    if (!stu?.id || !stu.user_id || !stu.auth_email || ['DISABLED', 'INACTIVE'].includes(String((stu as { status?: string | null }).status ?? 'ACTIVE').trim().toUpperCase())) {
      const rlBump = await bumpRateLimitsFailClosed(supabaseAdmin, [
        { bucket: idBucket, threshold: 5 },
        { bucket: ipBucket, threshold: 300 },
      ]);
      if (rlBump.unavailable) {
        return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
      }
      if (rlBump.lockedSec > 0) {
        return jsonResponse({ error: `Too many recovery completion attempts. Try again in ${rlBump.lockedSec} seconds.`, lockedSeconds: rlBump.lockedSec }, 429);
      }
      return jsonResponse({ error: 'Recovery session expired or invalid.' }, 401);
    }

    if (caller && caller.role === 'STUDENT' && stu.user_id !== caller.id) {
      return jsonResponse({ error: 'You can only update your own student account.' }, 403);
    }

    const { data: stuProf } = await supabaseAdmin
      .from('profiles')
      .select('role, account_status')
      .eq('id', stu.user_id)
      .maybeSingle();
    if (!stuProf || String(stuProf.role ?? '').trim().toUpperCase() !== 'STUDENT' || ['DISABLED', 'INACTIVE'].includes(String(stuProf.account_status ?? 'ACTIVE').trim().toUpperCase())) {
      return jsonResponse({ error: 'Student account is inactive or unavailable for recovery.' }, 403);
    }

    const { data: rec } = await supabaseAdmin
      .from('student_auth_recovery')
      .select('recovery_salt, recovery_hash, recovery_algo, reset_token_hash, reset_token_expires_at')
      .eq('student_id', stu.id)
      .maybeSingle();

    const providedTokenHash = await sha256Hex(recoveryToken);
    const nowIso = new Date().toISOString();
    const notExpired = Boolean(rec?.reset_token_expires_at && new Date(rec.reset_token_expires_at).getTime() > Date.now());
    if (!rec?.reset_token_hash || !notExpired || !constantTimeEqual(providedTokenHash, rec.reset_token_hash)) {
      const rlBump = await bumpRateLimitsFailClosed(supabaseAdmin, [
        { bucket: idBucket, threshold: 5 },
        { bucket: ipBucket, threshold: 300 },
      ]);
      if (rlBump.unavailable) {
        return jsonResponse({ error: 'Authentication security guard is temporarily unavailable. Please retry.' }, 503);
      }
      if (rlBump.lockedSec > 0) {
        return jsonResponse({ error: `Too many recovery completion attempts. Try again in ${rlBump.lockedSec} seconds.`, lockedSeconds: rlBump.lockedSec }, 429);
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

    const { data: claimedToken, error: claimErr } = await supabaseAdmin
      .from('student_auth_recovery')
      .update({
        reset_token_hash: null,
        reset_token_expires_at: null,
        recovery_salt: '__CONSUMED__',
        recovery_hash: '__CONSUMED__',
        recovery_algo: 'consumed',
        updated_at: nowIso,
      })
      .eq('student_id', stu.id)
      .eq('reset_token_hash', providedTokenHash)
      .gt('reset_token_expires_at', nowIso)
      .select('student_id');

    if (claimErr || !claimedToken || claimedToken.length === 0) {
      return jsonResponse({ error: 'Recovery session already used or expired. Verify again or contact your HOD.' }, 401);
    }

    let existingStuMeta: Record<string, unknown> = {};
    try {
      const { data: authLookup } = await supabaseAdmin.auth.admin.getUserById(stu.user_id);
      if (authLookup?.user?.user_metadata && typeof authLookup.user.user_metadata === 'object') {
        existingStuMeta = authLookup.user.user_metadata as Record<string, unknown>;
      }
    } catch {
      existingStuMeta = {};
    }

    const { error: updAuthErr } = await supabaseAdmin.auth.admin.updateUserById(stu.user_id, {
      password: newPassword,
      email_confirm: true,
      user_metadata: {
        ...existingStuMeta,
        role: 'STUDENT',
        student_code: studentId,
        must_change_password: false,
      },
    });
    if (updAuthErr) {
      // Restore claimed recovery record so transient Auth errors do not permanently lock out the student
      await supabaseAdmin
        .from('student_auth_recovery')
        .update({
          recovery_salt: rec.recovery_salt,
          recovery_hash: rec.recovery_hash,
          recovery_algo: rec.recovery_algo,
          reset_token_hash: rec.reset_token_hash,
          reset_token_expires_at: rec.reset_token_expires_at,
          updated_at: new Date().toISOString(),
        })
        .eq('student_id', stu.id);
      return jsonResponse({ error: sanitizeServerError(updAuthErr, 'Unable to update authentication password.') }, 500);
    }

    const { error: clearMcpErr } = await supabaseAdmin
      .from('profiles')
      .update({ must_change_password: false })
      .eq('id', stu.user_id);
    if (clearMcpErr) {
      return jsonResponse({ error: 'Password updated, but failed to clear first-login flag. Sign in and contact support if prompted again.' }, 500);
    }

    await revokeUserSessions(supabaseAdmin, stu.user_id);

    const authClient = createClient(supabaseUrl, anonKey || serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: signInData, error: signInErr } = await authClient.auth.signInWithPassword({
      email: stu.auth_email,
      password: newPassword,
    });

    await supabaseAdmin.rpc('student_auth_rl_clear', { p_bucket: idBucket });
    if (signInErr || !signInData?.session) {
      return jsonResponse({
        ok: true,
        session: null,
        requiresLogin: true,
        message: 'Password updated successfully. Please sign in with your Student ID and new password.',
      });
    }
    return jsonResponse({
      ok: true,
      session: {
        access_token: signInData.session.access_token,
        refresh_token: signInData.session.refresh_token,
      },
    });
  }

  return jsonResponse({ error: `Unsupported action "${action}".` }, 400);
});
