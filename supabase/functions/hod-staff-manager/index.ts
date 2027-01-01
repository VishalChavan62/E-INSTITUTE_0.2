// Supabase Edge Function: hod-staff-manager
// Handles privileged HOD/Admin provisioning of Faculty & Lab Assistant Auth accounts:
//   - Verifies caller JWT + active HOD (branch-scoped) or ADMIN role
//   - Creates verified Auth user with email_confirm: true & exact set password
//   - Atomically populates public.profiles and public.faculty with branch metadata
//   - Never touches caller's browser session and never stores plaintext passwords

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

function buildJsonResponse(
  body: Record<string, unknown>,
  status = 200,
  req?: Request,
  extraHeaders?: Record<string, string>
): Response {
  const { headers } = getCorsHeaders(req);
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      ...(extraHeaders ?? {}),
    },
  });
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

async function resolveHodScopeForStaff(
  supabaseAdmin: any,
  callerId: string,
  callerEmail: string
): Promise<{
  isGroupHod: boolean;
  groupCode: string | null;
  hodDept: string;
  hodBranchId: string | null;
  hodLevel: string | null;
  allowedBranchIds: Set<string>;
} | null> {
  const hodOrFilter = callerEmail
    ? `user_id.eq.${formatPostgrestValue(callerId)},email.ilike.${formatPostgrestValue(callerEmail)}`
    : `user_id.eq.${formatPostgrestValue(callerId)}`;
  const { data: hodRow } = await supabaseAdmin
    .from('hods')
    .select('id, department, branch_id, academic_level, account_status')
    .or(hodOrFilter)
    .limit(1)
    .maybeSingle();

  if (!hodRow) return null;
  const st = String(hodRow.account_status ?? 'ACTIVE').trim().toUpperCase();
  if (st === 'DISABLED' || st === 'INACTIVE') return null;

  const rawBranchId = (hodRow.branch_id as string | null) ?? null;
  if (rawBranchId) {
    const { data: br } = await supabaseAdmin
      .from('branches')
      .select('id, branch_name, academic_level, status')
      .eq('id', rawBranchId)
      .maybeSingle();
    if (!br || br.status !== 'ACTIVE') return null;
    return {
      isGroupHod: false,
      groupCode: null,
      hodDept: String(br.branch_name).trim(),
      hodBranchId: String(br.id),
      hodLevel: String(br.academic_level).trim().toUpperCase(),
      allowedBranchIds: new Set([String(br.id)]),
    };
  }

  // Group HOD resolution (never falls back to DIP-DESH by department name!)
  const { data: grpLinks } = await supabaseAdmin
    .from('hod_department_groups')
    .select('group_id, assigned_at')
    .eq('hod_id', hodRow.id)
    .eq('is_active', true)
    .order('assigned_at', { ascending: true });
  const grpIds = (grpLinks ?? []).map((g: { group_id?: string | null }) => g.group_id).filter(Boolean) as string[];
  if (grpIds.length > 0) {
    const { data: activeGroups } = await supabaseAdmin
      .from('department_groups')
      .select('id, group_code, status')
      .in('id', grpIds)
      .eq('status', 'ACTIVE');
    const activeGrpIds = (activeGroups ?? []).map((g: { id: string }) => g.id);
    if (activeGrpIds.length > 0) {
      const { data: dgbRows } = await supabaseAdmin
        .from('department_group_branches')
        .select('branch_id')
        .in('group_id', activeGrpIds);
      const bIds = Array.from(new Set((dgbRows ?? []).map((r: { branch_id?: string | null }) => r.branch_id).filter(Boolean))) as string[];
      if (bIds.length > 0) {
        const { data: brRows } = await supabaseAdmin
          .from('branches')
          .select('id, status')
          .in('id', bIds)
          .eq('status', 'ACTIVE');
        const allowedIds = new Set((brRows ?? []).map((b: { id: string }) => String(b.id)));
        if (allowedIds.size > 0) {
          const code = String(activeGroups?.[0]?.group_code ?? 'DESH').trim();
          return {
            isGroupHod: true,
            groupCode: code,
            hodDept: code,
            hodBranchId: null,
            hodLevel: null,
            allowedBranchIds: allowedIds,
          };
        }
      }
    }
  }

  // Reject bare 'DESH' string without branch_id/group link (never silently bind to DIP-DESH)
  const fallbackDept = String(hodRow.department ?? '').trim();
  const fallbackLevel = hodRow.academic_level ? String(hodRow.academic_level).trim().toUpperCase() : null;
  if (!fallbackDept || (fallbackDept.toUpperCase() === 'DESH' && !fallbackLevel)) {
    return null;
  }
  return {
    isGroupHod: false,
    groupCode: null,
    hodDept: fallbackDept,
    hodBranchId: null,
    hodLevel: fallbackLevel,
    allowedBranchIds: new Set<string>(),
  };
}

const STRICT_EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

function normalizeAndValidateEmail(raw: unknown): string | null {
  const email = String(raw ?? '')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim()
    .toLowerCase();
  if (!email || email.length > 254 || email.includes('..') || !STRICT_EMAIL_REGEX.test(email)) {
    return null;
  }
  return email;
}

function classifyServerError(err: unknown, fallback: string, defaultStatus = 500): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String((err as { message?: unknown })?.message ?? '');
  const code = String((err as { code?: unknown })?.code ?? '').toUpperCase();
  const statusHint = Number((err as { status?: unknown })?.status ?? 0);
  const lower = raw.toLowerCase();

  if (lower.includes('already') || code === '23505' || lower.includes('duplicate key') || statusHint === 409) {
    return { status: 409, message: 'An account or staff record with this email already exists.' };
  }
  if (lower.includes('too many') || lower.includes('rate limit') || statusHint === 429) {
    return { status: 429, message: 'Authentication provider rate limit reached. Wait a moment and retry.' };
  }
  if (code === '23503' || code === '23514' || code === '23502' || lower.includes('constraint')) {
    return { status: 409, message: 'Staff creation conflicted with an existing database constraint or assignment.' };
  }
  if (lower.includes('password') && (lower.includes('weak') || lower.includes('short') || lower.includes('character'))) {
    return { status: 400, message: 'Password does not meet security requirements.' };
  }
  if (lower.includes('invalid') && lower.includes('email')) {
    return { status: 400, message: 'A valid institutional email address is required.' };
  }
  if (lower.includes('timeout') || lower.includes('unavailable') || statusHint === 503 || statusHint === 504) {
    return { status: 503, message: 'Authentication or database service is temporarily busy. Please retry.' };
  }
  return { status: defaultStatus, message: fallback };
}

function sanitizeServerError(err: unknown, fallback: string): string {
  return classifyServerError(err, fallback).message;
}

function formatPostgrestValue(raw: string): string {
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (/^[A-Za-z0-9@._+-]+$/.test(cleaned)) return cleaned;
  return `"${cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

const SAFE_TEXT_RE = /^[^<>\x00-\x1F\x7F]+$/;
const SAFE_MOBILE_RE = /^[0-9+\-\s()]{6,20}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty',
  'qwerty123',
  'admin123',
  'admin@123',
  'welcome123',
  'letmein123',
  'institute123',
  'abc12345',
  'test1234',
]);

function isStrongPassword(password: string, contextEmail?: string | null): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password must not exceed 128 characters.';
  if (password !== password.trim() || /[\x00-\x1F\x7F]/.test(password)) {
    return 'Password cannot begin/end with spaces or contain control characters.';
  }
  if (!/[A-Z]/.test(password)) return 'Password must include at least one uppercase letter.';
  if (!/[a-z]/.test(password)) return 'Password must include at least one lowercase letter.';
  if (!/[0-9]/.test(password)) return 'Password must include at least one number.';
  if (!/[^A-Za-z0-9\s]/.test(password)) return 'Password must include at least one special character.';
  if (COMMON_WEAK_PASSWORDS.has(password.toLowerCase())) {
    return 'Please choose a less predictable password.';
  }
  const emailLocal = String(contextEmail ?? '').split('@')[0]?.trim().toLowerCase() ?? '';
  if (emailLocal.length >= 3 && password.toLowerCase().includes(emailLocal)) {
    return 'Password must not contain the user email identifier.';
  }
  return null;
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

  const authHeader = req.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Missing bearer authorization token.' }, 401);
  }

  const token = authHeader.slice(7).trim();
  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const supabaseCaller = createClient(supabaseUrl, anonKey || serviceRoleKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1. Cryptographically verify caller JWT
  const {
    data: { user: caller },
    error: callerErr,
  } = await supabaseAdmin.auth.getUser(token);

  if (callerErr || !caller) {
    return jsonResponse({ error: 'Unauthorized or invalid session token.' }, 401);
  }

  const { data: callerProfile, error: profErr } = await supabaseAdmin
    .from('profiles')
    .select('id, email, role, account_status')
    .eq('id', caller.id)
    .maybeSingle();

  const callerRole = String(callerProfile?.role ?? '').trim().toUpperCase();
  const callerStatus = String(callerProfile?.account_status ?? 'ACTIVE').trim().toUpperCase();

  if (
    profErr ||
    !callerProfile ||
    ['DISABLED', 'INACTIVE'].includes(callerStatus) ||
    !['ADMIN', 'HOD'].includes(callerRole)
  ) {
    return jsonResponse({ error: 'Forbidden: active HOD or Administrator role is required.' }, 403);
  }

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request payload.' }, 400);
  }

  const action = String(payload.action ?? '');

  // --------------------------------------------------------------------------
  // ACTION: RESET FACULTY / STAFF PASSWORD (BRANCH-ISOLATED FOR HOD, ADMIN ALLOWED)
  // --------------------------------------------------------------------------
  if (action === 'reset_staff_password') {
    const staffId = String(payload.staffId ?? '').trim();
    const newPassword = String(payload.password ?? '');
    const mustChangePassword = payload.mustChangePassword !== false;
    const callerEmail = (caller.email ?? callerProfile.email ?? '').trim().toLowerCase();

    const recordAudit = async (params: {
      targetUserId?: string | null;
      targetEmail?: string | null;
      targetRole?: string;
      branchId?: string | null;
      department?: string | null;
      status: 'SUCCESS' | 'DENIED' | 'FAILED';
      reason?: string | null;
    }) => {
      try {
        await supabaseAdmin.from('password_reset_audit_logs').insert({
          actor_id: caller.id,
          actor_email: callerEmail || null,
          actor_role: callerRole,
          target_user_id: params.targetUserId ?? null,
          target_email: params.targetEmail ? String(params.targetEmail).toLowerCase() : null,
          target_role: params.targetRole ?? 'FACULTY',
          branch_id: params.branchId ?? null,
          department: params.department ?? null,
          reset_via: 'edge_function',
          must_change_password: mustChangePassword,
          status: params.status,
          failure_reason: params.reason ? String(params.reason).slice(0, 300) : null,
        });
      } catch {
        // Ignore if 030 audit table not yet migrated
      }
    };

    if (!staffId || !UUID_RE.test(staffId)) {
      return jsonResponse({ error: 'Valid staff record identifier is required.' }, 400);
    }

    try {
      const { data: rlSec, error: rlErr } = await supabaseAdmin.rpc('password_reset_rl_check_and_bump', {
        p_bucket: `reset_actor:${caller.id}`,
        p_max_attempts: 10,
        p_window_seconds: 300,
        p_lock_seconds: 300,
      });
      if (rlErr) {
        const missing =
          rlErr.code === 'PGRST202' ||
          rlErr.code === '42883' ||
          String(rlErr.message ?? '').toLowerCase().includes('password_reset_rl_check_and_bump');
        if (!missing) {
          return jsonResponse({ error: 'Security rate-limit guard unavailable. Please retry shortly.' }, 503);
        }
      } else if (typeof rlSec === 'number' && rlSec > 0) {
        await recordAudit({ status: 'DENIED', reason: `Rate limited (${rlSec}s)` });
        return buildJsonResponse(
          { error: `Too many password reset attempts. Please try again in ${rlSec} seconds.`, lockedSeconds: rlSec },
          429,
          req,
          { 'Retry-After': String(Math.max(1, Math.ceil(rlSec))) }
        );
      }
    } catch {
      return jsonResponse({ error: 'Security rate-limit guard unavailable. Please retry shortly.' }, 503);
    }

    // Resolve caller HOD canonical branch strictly from DB (never trust frontend payload branch)
    let hodDept = '';
    let hodBranchId: string | null = null;
    let hodLevel: string | null = null;
    let hodAllowedBranchIds = new Set<string>();
    let hodIsGroup = false;

    if (callerRole === 'HOD') {
      const resolvedScope = await resolveHodScopeForStaff(supabaseAdmin, caller.id, callerEmail);
      if (!resolvedScope) {
        await recordAudit({ status: 'DENIED', reason: 'Caller HOD profile missing, inactive, or lacks valid branch/group.' });
        return jsonResponse({ error: 'Forbidden: HOD profile is disabled, inactive, or lacks an assigned branch/group.' }, 403);
      }
      hodDept = resolvedScope.hodDept;
      hodBranchId = resolvedScope.hodBranchId;
      hodLevel = resolvedScope.hodLevel;
      hodAllowedBranchIds = resolvedScope.allowedBranchIds;
      hodIsGroup = resolvedScope.isGroupHod;
    }

    // Fetch target staff record strictly from faculty directory (or unassigned LAB_ASSISTANT profile)
    const { data: targetFacRow, error: facErr } = await supabaseAdmin
      .from('faculty')
      .select('id, name, email, department, branch_id, academic_level, account_status')
      .eq('id', staffId)
      .maybeSingle();

    const targetFac = targetFacRow as {
      id: string;
      name: string | null;
      email: string | null;
      department: string | null;
      branch_id: string | null;
      academic_level: string | null;
      account_status: string | null;
    } | null;

    let targetProfile: { id: string; email: string; role: string } | null = null;

    if (!targetFac && !facErr) {
      const { data: profOnly } = await supabaseAdmin
        .from('profiles')
        .select('id, email, role')
        .eq('id', staffId)
        .maybeSingle();
      if (profOnly && String(profOnly.role ?? '').trim().toUpperCase() === 'LAB_ASSISTANT') {
        targetProfile = profOnly as { id: string; email: string; role: string };
      }
    }

    if (facErr || (!targetFac && !targetProfile)) {
      await recordAudit({ status: 'FAILED', reason: 'Target faculty record not found.' });
      return jsonResponse({ error: 'Target faculty member record was not found.' }, 404);
    }

    // Strict branch + course-level ownership verification for HOD requests (includes multi-branch faculty_branches)
    if (callerRole === 'HOD' && targetFac) {
      const facBranchId = (targetFac.branch_id as string | null) ?? null;
      const facLevel = targetFac.academic_level ? String(targetFac.academic_level).trim().toUpperCase() : null;
      const facDept = String(targetFac.department ?? '').trim().toLowerCase();
      const hodNormLevel = hodLevel ? hodLevel.trim().toUpperCase() : null;

      let branchAuthorized = false;
      if (hodIsGroup) {
        branchAuthorized = Boolean(facBranchId && hodAllowedBranchIds.has(facBranchId));
      } else if (facBranchId && hodBranchId) {
        branchAuthorized = facBranchId === hodBranchId;
      } else if (facDept && hodDept && facDept === hodDept.toLowerCase()) {
        branchAuthorized = Boolean(facLevel && hodNormLevel && facLevel === hodNormLevel);
      }

      if (!branchAuthorized) {
        const { data: fbRows } = await supabaseAdmin
          .from('faculty_branches')
          .select('branch_id, department, academic_level, status')
          .eq('faculty_id', targetFac.id);

        branchAuthorized = (fbRows ?? []).some(
          (fb: { branch_id?: string | null; department?: string | null; academic_level?: string | null; status?: string | null }) => {
            if (String(fb.status ?? 'ACTIVE').trim().toUpperCase() !== 'ACTIVE') return false;
            if (hodIsGroup) return Boolean(fb.branch_id && hodAllowedBranchIds.has(String(fb.branch_id)));
            if (fb.branch_id && hodBranchId) return fb.branch_id === hodBranchId;
            const fbDept = String(fb.department ?? '').trim().toLowerCase();
            const fbLevel = fb.academic_level ? String(fb.academic_level).trim().toUpperCase() : null;
            return Boolean(
              fbDept && hodDept && fbDept === hodDept.toLowerCase() && fbLevel && hodNormLevel && fbLevel === hodNormLevel
            );
          }
        );
      }

      // DESH Group HOD semester scope: fail closed on query error and deny reset if faculty holds ANY active Sem 3-8 allocation in group branches
      if (branchAuthorized && hodIsGroup) {
        const { data: groupAllocs, error: groupAllocErr } = await supabaseAdmin
          .from('subject_allocations')
          .select('branch_id, semester, status')
          .eq('faculty_id', targetFac.id)
          .in('branch_id', Array.from(hodAllowedBranchIds));
        if (groupAllocErr) {
          return jsonResponse({ error: 'Unable to verify faculty semester scope. Please retry.' }, 500);
        }
        const activeGroupAllocs = (groupAllocs ?? []).filter(
          (a: { status?: string | null }) => String(a.status ?? 'ACTIVE').trim().toUpperCase() === 'ACTIVE'
        );
        if (activeGroupAllocs.length > 0) {
          const hasNonFyAlloc = activeGroupAllocs.some((a: { semester?: string | null }) => {
            const m = /^(?:sem(?:ester)?[\s_-]*)?0*([1-8])$/i.exec(String(a.semester ?? '').trim());
            return !m || Number(m[1]) > 2;
          });
          if (hasNonFyAlloc) {
            await recordAudit({
              targetUserId: targetFac.id,
              targetEmail: targetFac.email,
              branchId: facBranchId,
              department: targetFac.department,
              status: 'DENIED',
              reason: 'DESH Group HOD password reset blocked for non-FY faculty.',
            });
            return jsonResponse(
              { error: 'Access denied: DESH Group HOD can reset passwords only for First Year (Sem 1-2) faculty.' },
              403
            );
          }
        }
      }

      if (!branchAuthorized) {
        await recordAudit({
          targetUserId: targetFac.id,
          targetEmail: targetFac.email,
          branchId: facBranchId,
          department: targetFac.department,
          status: 'DENIED',
          reason: 'Cross-branch staff password reset blocked.',
        });
        return jsonResponse(
          { error: 'Access denied: you can reset passwords only for faculty belonging to your assigned branch.' },
          403
        );
      }
    } else if (callerRole === 'HOD' && targetProfile && !targetFac) {
      const { data: canManage, error: canManageErr } = await supabaseCaller.rpc('hod_can_manage_staff_profile', {
        p_profile_id: targetProfile.id,
        p_profile_email: targetProfile.email,
        p_role: targetProfile.role,
      });
      if (canManageErr || canManage !== true) {
        await recordAudit({
          targetUserId: targetProfile.id,
          targetEmail: targetProfile.email,
          targetRole: targetProfile.role,
          status: 'DENIED',
          reason: 'Cross-branch lab assistant profile password reset blocked (fail-closed).',
        });
        return jsonResponse(
          { error: 'Access denied: you can reset passwords only for staff belonging to your assigned branch.' },
          403
        );
      }
    }

    // Resolve target profile + canonical Supabase Auth user (without ever creating duplicates)
    if (!targetProfile && targetFac) {
      const { data: pById } = await supabaseAdmin
        .from('profiles')
        .select('id, email, role')
        .eq('id', targetFac.id)
        .maybeSingle();
      if (pById) {
        targetProfile = pById as { id: string; email: string; role: string };
      } else if (targetFac.email) {
        const { data: pByEmail } = await supabaseAdmin
          .from('profiles')
          .select('id, email, role')
          .ilike('email', String(targetFac.email).trim().toLowerCase())
          .maybeSingle();
        if (pByEmail) targetProfile = pByEmail as { id: string; email: string; role: string };
      }
    }

    let authUser: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null = null;
    const candidateIds = Array.from(
      new Set([targetProfile?.id, targetFac?.id].filter((v): v is string => Boolean(v)))
    );
    for (const cid of candidateIds) {
      const { data: byIdData } = await supabaseAdmin.auth.admin.getUserById(cid).catch(() => ({ data: null }));
      if (byIdData?.user?.id) {
        authUser = byIdData.user as { id: string; email?: string; user_metadata?: Record<string, unknown> };
        break;
      }
    }

    const lookupEmail = String(targetProfile?.email ?? targetFac?.email ?? '').trim().toLowerCase();
    if (!authUser && lookupEmail) {
      try {
        const { data: resolvedRpc } = await supabaseAdmin.rpc('admin_resolve_existing_faculty_email', {
          p_email: lookupEmail,
        });
        const rpcUid = resolvedRpc && typeof resolvedRpc === 'object' ? (resolvedRpc as { user_id?: string }).user_id : null;
        if (rpcUid) {
          const { data: rpcAuthData } = await supabaseAdmin.auth.admin.getUserById(String(rpcUid)).catch(() => ({ data: null }));
          if (rpcAuthData?.user?.id) {
            authUser = rpcAuthData.user as { id: string; email?: string; user_metadata?: Record<string, unknown> };
          }
        }
      } catch {
        // Optional 033 lookup RPC fallback
      }
    }

    if (!authUser?.id) {
      await recordAudit({
        targetUserId: targetProfile?.id ?? null,
        targetEmail: targetProfile?.email ?? targetFac?.email ?? null,
        branchId: hodBranchId ?? targetFac?.branch_id ?? null,
        department: hodDept || targetFac?.department || null,
        status: 'FAILED',
        reason: 'Target faculty Auth login user not found.',
      });
      return jsonResponse(
        {
          error: !targetProfile
            ? 'No Supabase Auth login account exists for this faculty email yet. Provision or activate their login account before resetting password.'
            : 'Authentication account for this staff user was not found.',
        },
        404
      );
    }

    const profRole = String(targetProfile?.role ?? '').trim().toUpperCase();
    const metaRole = String(authUser.user_metadata?.role ?? '').trim().toUpperCase();
    if (
      (profRole && !['FACULTY', 'LAB_ASSISTANT'].includes(profRole)) ||
      (metaRole && !['FACULTY', 'LAB_ASSISTANT'].includes(metaRole))
    ) {
      await recordAudit({
        targetUserId: authUser.id,
        targetEmail: authUser.email ?? targetProfile?.email ?? targetFac?.email ?? null,
        targetRole: profRole || metaRole || 'UNKNOWN',
        branchId: hodBranchId ?? targetFac?.branch_id ?? null,
        department: hodDept || targetFac?.department || null,
        status: 'DENIED',
        reason: `Role mismatch: cannot reset ${profRole || metaRole} via staff endpoint.`,
      });
      return jsonResponse(
        { error: 'Forbidden: target account role is not eligible for faculty password reset.' },
        403
      );
    }

    const actualTargetRole = profRole || metaRole || 'FACULTY';
    const targetEmail = String(authUser.email ?? targetProfile?.email ?? targetFac?.email ?? '').trim().toLowerCase();

    if (authUser.id === caller.id) {
      await recordAudit({
        targetUserId: authUser.id,
        targetEmail,
        targetRole: actualTargetRole,
        status: 'DENIED',
        reason: 'Self password reset rejected.',
      });
      return jsonResponse({ error: 'Use Set Personal Password to change your own account password.' }, 400);
    }

    const pwIssue = isStrongPassword(newPassword, targetEmail);
    if (pwIssue) {
      return jsonResponse({ error: pwIssue }, 400);
    }

    const existingMeta: Record<string, unknown> =
      authUser.user_metadata && typeof authUser.user_metadata === 'object'
        ? authUser.user_metadata
        : {};

    const { error: updAuthErr } = await supabaseAdmin.auth.admin.updateUserById(authUser.id, {
      password: newPassword,
      email_confirm: true,
      user_metadata: {
        ...existingMeta,
        role: actualTargetRole,
        must_change_password: mustChangePassword,
      },
    });

    if (updAuthErr) {
      await recordAudit({
        targetUserId: targetProfile?.id ?? authUser.id,
        targetEmail,
        targetRole: actualTargetRole,
        branchId: hodBranchId ?? targetFac?.branch_id ?? null,
        department: hodDept || targetFac?.department || null,
        status: 'FAILED',
        reason: 'Auth update failed.',
      });
      return jsonResponse(
        { error: sanitizeServerError(updAuthErr, 'Unable to update staff password in authentication provider.') },
        500
      );
    }

    let resolvedProfileId: string | null = targetProfile?.id ?? null;
    if (!targetProfile) {
      const { error: healProfErr } = await supabaseAdmin.from('profiles').upsert(
        {
          id: authUser.id,
          email: targetEmail,
          role: actualTargetRole,
          account_status: 'ACTIVE',
          must_change_password: mustChangePassword,
        },
        { onConflict: 'id' }
      );
      if (healProfErr) {
        await recordAudit({
          targetEmail,
          targetRole: actualTargetRole,
          branchId: hodBranchId ?? targetFac?.branch_id ?? null,
          department: hodDept || targetFac?.department || null,
          status: 'FAILED',
          reason: 'Failed to create/update must_change_password profile link.',
        });
        return jsonResponse({ error: 'Password updated, but profile security flag could not be saved.' }, 500);
      }
      resolvedProfileId = authUser.id;
    } else {
      const { error: updProfErr } = await supabaseAdmin
        .from('profiles')
        .update({ must_change_password: mustChangePassword })
        .eq('id', targetProfile.id);

      if (updProfErr) {
        await recordAudit({
          targetUserId: targetProfile.id,
          targetEmail,
          targetRole: actualTargetRole,
          branchId: hodBranchId ?? targetFac?.branch_id ?? null,
          department: hodDept || targetFac?.department || null,
          status: 'FAILED',
          reason: 'Failed to update must_change_password flag.',
        });
        return jsonResponse({ error: 'Password updated, but profile security flag could not be saved.' }, 500);
      }
    }

    await revokeUserSessions(supabaseAdmin, authUser.id);

    await recordAudit({
      targetUserId: resolvedProfileId,
      targetEmail,
      targetRole: actualTargetRole,
      branchId: hodBranchId ?? targetFac?.branch_id ?? null,
      department: hodDept || targetFac?.department || null,
      status: 'SUCCESS',
    });

    return jsonResponse(
      {
        success: true,
        staffId: targetFac?.id ?? staffId,
        userId: authUser.id,
        email: targetEmail,
        role: actualTargetRole,
        department: hodDept || targetFac?.department || null,
        mustChangePassword,
        confirmed: true,
      },
      200
    );
  }

  if (action !== 'create_staff') {
    return jsonResponse({ error: `Unsupported action "${action}".` }, 400);
  }

  const name = String(payload.name ?? '').trim();
  const email = normalizeAndValidateEmail(payload.email) ?? '';
  const password = String(payload.password ?? '');
  const staffRole = String(payload.staffRole ?? 'FACULTY').trim().toUpperCase();
  const requestedDept = String(payload.department ?? '').trim();
  const requestedBranchId = payload.branchId ? String(payload.branchId).trim() : null;
  const requestedBranchIds = Array.isArray(payload.branchIds)
    ? Array.from(
      new Set(
        payload.branchIds
          .map((v: unknown) => String(v ?? '').trim())
          .filter((v: string) => UUID_RE.test(v))
      )
    )
    : [];
  const requestedLevel = payload.academicLevel ? String(payload.academicLevel).trim().toUpperCase() : null;
  const employeeId = payload.employeeId ? String(payload.employeeId).trim() : null;
  const rawStatus = String(payload.accountStatus ?? 'ACTIVE').trim().toUpperCase();
  const accountStatus = rawStatus === 'INACTIVE' || rawStatus === 'DISABLED' ? 'INACTIVE' : 'ACTIVE';
  const profileStatus = accountStatus === 'ACTIVE' ? 'ACTIVE' : 'DISABLED';
  const mustChangePassword = Boolean(payload.mustChangePassword);
  const mobile = payload.mobile ? String(payload.mobile).trim() : '';

  if (name.length < 2 || name.length > 100 || !SAFE_TEXT_RE.test(name)) {
    return jsonResponse({ error: 'Full name must be 2–100 valid characters without HTML brackets.' }, 400);
  }
  if (!['FACULTY', 'LAB_ASSISTANT'].includes(staffRole)) {
    return jsonResponse({ error: 'Invalid staff role. Allowed: FACULTY or LAB_ASSISTANT.' }, 400);
  }
  if (!email) {
    return jsonResponse({ error: 'Please enter a valid email address (e.g., name@domain.com).' }, 400);
  }
  if (requestedDept && (requestedDept.length > 100 || !SAFE_TEXT_RE.test(requestedDept))) {
    return jsonResponse({ error: 'Department name contains invalid characters or exceeds 100 characters.' }, 400);
  }
  if (employeeId && (employeeId.length > 50 || !SAFE_TEXT_RE.test(employeeId))) {
    return jsonResponse({ error: 'Employee ID contains invalid characters or exceeds 50 characters.' }, 400);
  }
  if (mobile && !SAFE_MOBILE_RE.test(mobile)) {
    return jsonResponse({ error: 'Mobile number format is invalid.' }, 400);
  }

  const pwIssue = isStrongPassword(password, email);
  if (pwIssue) {
    return jsonResponse({ error: pwIssue }, 400);
  }

  // 2. Enforce HOD branch isolation & resolve canonical branch metadata
  let resolvedDepartment = requestedDept;
  let resolvedBranchId: string | null = requestedBranchId;
  let resolvedLevel: string | null = requestedLevel === 'DIPLOMA' || requestedLevel === 'DEGREE' ? requestedLevel : null;
  const effectiveBranchIds =
    callerRole === 'ADMIN' && staffRole === 'FACULTY'
      ? Array.from(
        new Set(
          [...requestedBranchIds, ...(requestedBranchId && UUID_RE.test(requestedBranchId) ? [requestedBranchId] : [])]
        )
      )
      : [];

  if (callerRole === 'ADMIN' && staffRole === 'FACULTY' && !resolvedBranchId && effectiveBranchIds.length > 0) {
    resolvedBranchId = effectiveBranchIds[0];
  }

  if (callerRole === 'HOD') {
    const callerEmail = (caller.email ?? callerProfile.email ?? '').trim().toLowerCase();
    const resolvedScope = await resolveHodScopeForStaff(supabaseAdmin, caller.id, callerEmail);
    if (!resolvedScope) {
      return jsonResponse({ error: 'Forbidden: HOD profile is disabled, inactive, or missing valid branch/group.' }, 403);
    }

    if (resolvedScope.isGroupHod) {
      if (!requestedBranchId || !resolvedScope.allowedBranchIds.has(requestedBranchId)) {
        return jsonResponse(
          { error: `Access denied: select one actual branch assigned to ${resolvedScope.groupCode || 'DESH'} group.` },
          403
        );
      }
      const { data: br, error: brErr } = await supabaseAdmin
        .from('branches')
        .select('id, branch_name, academic_level, status')
        .eq('id', requestedBranchId)
        .maybeSingle();
      if (brErr || !br || br.status !== 'ACTIVE') {
        return jsonResponse({ error: 'Selected department branch was not found or is inactive.' }, 400);
      }
      resolvedBranchId = String(br.id);
      resolvedDepartment = String(br.branch_name).trim();
      resolvedLevel = String(br.academic_level).trim().toUpperCase();
    } else {
      const hodDept = resolvedScope.hodDept;
      resolvedBranchId = resolvedScope.hodBranchId;
      resolvedLevel = resolvedScope.hodLevel;
      if (!hodDept) {
        return jsonResponse({ error: 'Your HOD profile does not have an assigned department.' }, 403);
      }
      if (requestedBranchId && resolvedBranchId && requestedBranchId !== resolvedBranchId) {
        return jsonResponse(
          { error: `Access denied: HOD for ${hodDept} cannot provision staff in another branch.` },
          403
        );
      }
      if (requestedDept && requestedDept.toLowerCase() !== hodDept.toLowerCase()) {
        return jsonResponse(
          { error: `Access denied: HOD for ${hodDept} cannot provision staff in department "${requestedDept}".` },
          403
        );
      }
      resolvedDepartment = hodDept;
    }
  } else if (resolvedBranchId) {
    const { data: br, error: brErr } = await supabaseAdmin
      .from('branches')
      .select('id, branch_name, academic_level')
      .eq('id', resolvedBranchId)
      .maybeSingle();
    if (brErr || !br) {
      return jsonResponse({ error: 'Selected department branch was not found.' }, 400);
    }
    resolvedDepartment = resolvedDepartment || String(br.branch_name ?? '').trim();
    resolvedLevel = String(br.academic_level ?? resolvedLevel ?? '').trim() || null;
  }

  if (!resolvedDepartment) {
    return jsonResponse({ error: 'Department is required.' }, 400);
  }

  // 3. Existing-identity lookup across auth.users (via RPC), profiles & faculty
  let resolvedExistingUserId: string | null = null;
  let resolvedExistingRole = '';
  let resolvedExistingName: string | null = null;
  let resolvedExistingPrimaryBranchId: string | null = null;
  let resolvedExistingAssignedBranchIds: string[] = [];

  const { data: rpcExisting, error: rpcExistingErr } = await supabaseAdmin.rpc(
    'admin_resolve_existing_faculty_email',
    { p_email: email }
  );

  if (!rpcExistingErr && rpcExisting && typeof rpcExisting === 'object') {
    const row = rpcExisting as Record<string, unknown>;
    if (row.exists) {
      resolvedExistingUserId = row.user_id ? String(row.user_id) : row.faculty_id ? String(row.faculty_id) : null;
      resolvedExistingRole = String(row.role ?? '').trim().toUpperCase();
      resolvedExistingName = row.name ? String(row.name) : null;
      resolvedExistingPrimaryBranchId = row.branch_id ? String(row.branch_id) : null;
      resolvedExistingAssignedBranchIds = Array.isArray(row.assigned_branch_ids)
        ? row.assigned_branch_ids.map((v) => String(v ?? '').trim()).filter(Boolean)
        : [];
    }
  } else {
    const [{ data: existingProfile }, { data: existingFaculty }] = await Promise.all([
      supabaseAdmin.from('profiles').select('id, role').ilike('email', email).maybeSingle(),
      supabaseAdmin.from('faculty').select('id, name, branch_id').ilike('email', email).maybeSingle(),
    ]);
    if (existingProfile?.id || existingFaculty?.id) {
      resolvedExistingUserId = (existingFaculty?.id ?? existingProfile?.id) as string;
      resolvedExistingRole = String(existingProfile?.role ?? (existingFaculty?.id ? 'FACULTY' : '')).trim().toUpperCase();
      resolvedExistingName = existingFaculty?.name ? String(existingFaculty.name) : null;
      resolvedExistingPrimaryBranchId = existingFaculty?.branch_id ? String(existingFaculty.branch_id) : null;
      const { data: fbRows } = await supabaseAdmin
        .from('faculty_branches')
        .select('branch_id, status')
        .eq('faculty_id', resolvedExistingUserId);
      resolvedExistingAssignedBranchIds = [
        ...((fbRows ?? [])
          .filter((r: { status?: string | null }) => String(r.status ?? 'ACTIVE').toUpperCase() === 'ACTIVE')
          .map((r: { branch_id?: string | null }) => String(r.branch_id ?? '').trim())),
        ...(resolvedExistingPrimaryBranchId ? [resolvedExistingPrimaryBranchId] : []),
      ].filter(Boolean);
    }
  }

  if (resolvedExistingUserId) {
    if (staffRole !== 'FACULTY') {
      return jsonResponse(
        { error: `A ${staffRole === 'LAB_ASSISTANT' ? 'Lab Assistant' : 'staff'} account with email "${email}" already exists.` },
        409
      );
    }
    if (resolvedExistingRole && resolvedExistingRole !== 'FACULTY') {
      return jsonResponse(
        { error: `Cannot reuse "${email}": this email already belongs to an existing ${resolvedExistingRole} account.` },
        409
      );
    }

    const targetBranchIds =
      callerRole === 'ADMIN' && effectiveBranchIds.length > 0
        ? effectiveBranchIds
        : resolvedBranchId
          ? [resolvedBranchId]
          : [];

    if (targetBranchIds.length === 0) {
      return jsonResponse({ error: 'Faculty already assigned to this branch.' }, 409);
    }

    const existingSet = new Set(resolvedExistingAssignedBranchIds);
    const newlyAddedBranchIds = targetBranchIds.filter((bid) => !existingSet.has(bid));
    if (newlyAddedBranchIds.length === 0) {
      return jsonResponse({ error: 'Faculty already assigned to this branch.' }, 409);
    }

    const displayName = resolvedExistingName || (name.length >= 2 ? name : email.split('@')[0]);
    const mergedBranchIds = Array.from(new Set([...resolvedExistingAssignedBranchIds, ...targetBranchIds]));
    const primaryBid = resolvedExistingPrimaryBranchId ?? resolvedBranchId ?? mergedBranchIds[0];

    const [{ data: existingProfRow }, { data: existingFacRow }] = await Promise.all([
      supabaseAdmin.from('profiles').select('account_status').eq('id', resolvedExistingUserId).maybeSingle(),
      supabaseAdmin.from('faculty').select('department, academic_level, branch_id, employee_id, account_status').eq('id', resolvedExistingUserId).maybeSingle(),
    ]);
    const { error: pUpdErr } = await supabaseAdmin.from('profiles').upsert(
      {
        id: resolvedExistingUserId,
        email,
        role: 'FACULTY',
        account_status: existingProfRow?.account_status ?? profileStatus,
      },
      { onConflict: 'id' }
    );
    if (pUpdErr) {
      return jsonResponse({ error: sanitizeServerError(pUpdErr, 'Failed to sync existing faculty profile.') }, 500);
    }
    const { error: fUpdErr } = await supabaseAdmin.from('faculty').upsert(
      {
        id: resolvedExistingUserId,
        name: displayName,
        email,
        department: existingFacRow?.department ?? resolvedDepartment,
        academic_level: existingFacRow?.academic_level ?? resolvedLevel,
        branch_id: existingFacRow?.branch_id ?? primaryBid,
        employee_id: existingFacRow?.employee_id ?? employeeId,
        account_status: existingFacRow?.account_status ?? accountStatus,
      },
      { onConflict: 'id' }
    );
    if (fUpdErr) {
      return jsonResponse({ error: sanitizeServerError(fUpdErr, 'Failed to sync existing faculty directory record.') }, 500);
    }

    const { error: assignErr } = await supabaseAdmin.rpc('admin_assign_faculty_branches', {
      p_faculty_id: resolvedExistingUserId,
      p_branch_ids: mergedBranchIds,
      p_primary_branch_id: primaryBid,
    });

    if (assignErr) {
      for (const bid of mergedBranchIds) {
        const { data: brRow } = await supabaseAdmin
          .from('branches')
          .select('id, branch_name, academic_level')
          .eq('id', bid)
          .maybeSingle();
        if (brRow) {
          const { error: fbErr } = await supabaseAdmin.from('faculty_branches').upsert(
            {
              faculty_id: resolvedExistingUserId,
              branch_id: brRow.id,
              academic_level: brRow.academic_level,
              department: brRow.branch_name,
              is_primary: brRow.id === primaryBid,
              status: 'ACTIVE',
            },
            { onConflict: 'faculty_id,branch_id' }
          );
          if (fbErr) {
            return jsonResponse({ error: sanitizeServerError(fbErr, 'Failed to assign faculty branch mapping.') }, 500);
          }
        }
      }
    }

    return jsonResponse(
      {
        userId: resolvedExistingUserId,
        email,
        role: 'FACULTY',
        department: resolvedDepartment,
        branchId: primaryBid,
        branchIds: mergedBranchIds,
        academicLevel: resolvedLevel,
        linkedExisting: true,
        confirmed: true,
      },
      200
    );
  }

  // 4. Create verified Auth account (email_confirm: true skips signup mailer & supports concurrent requests)
  const { data: createdAuth, error: createAuthErr } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { trusted_role: staffRole },
    user_metadata: {
      name,
      role: staffRole,
      department: resolvedDepartment,
      mobile: mobile || undefined,
      must_change_password: mustChangePassword,
    },
  });

  if (createAuthErr || !createdAuth?.user) {
    const classified = classifyServerError(createAuthErr, 'Unable to create authentication account.', 400);
    return jsonResponse({ error: classified.message }, classified.status);
  }

  const newUserId = createdAuth.user.id;

  try {
    // Prefer single-transaction PostgreSQL RPC (migration 032) when available
    const { error: atomicErr } = await supabaseAdmin.rpc('provision_finalize_staff_atomic', {
      p_user_id: newUserId,
      p_name: name,
      p_email: email,
      p_role: staffRole,
      p_department: resolvedDepartment,
      p_branch_id: resolvedBranchId,
      p_academic_level: resolvedLevel,
      p_employee_id: employeeId,
      p_account_status: accountStatus,
      p_must_change_password: mustChangePassword,
    });

    const atomicMissing =
      Boolean(atomicErr) &&
      (atomicErr?.code === 'PGRST202' ||
        atomicErr?.code === '42883' ||
        String(atomicErr?.message ?? '').toLowerCase().includes('provision_finalize_staff_atomic'));

    if (atomicErr && !atomicMissing) {
      throw atomicErr;
    }

    if (atomicMissing) {
      const { error: upsertProfErr } = await supabaseAdmin.from('profiles').upsert(
        {
          id: newUserId,
          email,
          role: staffRole,
          account_status: profileStatus,
          must_change_password: mustChangePassword,
        },
        { onConflict: 'id' }
      );
      if (upsertProfErr) throw upsertProfErr;

      const { error: upsertFacErr } = await supabaseAdmin.from('faculty').upsert(
        {
          id: newUserId,
          name,
          email,
          department: resolvedDepartment,
          academic_level: resolvedLevel,
          branch_id: resolvedBranchId,
          employee_id: employeeId,
          account_status: accountStatus,
        },
        { onConflict: 'id' }
      );
      if (upsertFacErr) throw upsertFacErr;
    }

    if (callerRole === 'ADMIN' && staffRole === 'FACULTY' && effectiveBranchIds.length > 0) {
      const { error: assignErr } = await supabaseAdmin.rpc('admin_assign_faculty_branches', {
        p_faculty_id: newUserId,
        p_branch_ids: effectiveBranchIds,
        p_primary_branch_id: resolvedBranchId ?? effectiveBranchIds[0],
      });
      const assignMissing =
        Boolean(assignErr) &&
        (assignErr?.code === 'PGRST202' ||
          assignErr?.code === '42883' ||
          assignErr?.code === '42P01' ||
          String(assignErr?.message ?? '').toLowerCase().includes('admin_assign_faculty_branches'));
      if (assignErr && (!assignMissing || effectiveBranchIds.length > 1)) {
        throw assignErr;
      }
    }

    return jsonResponse(
      {
        userId: newUserId,
        email,
        role: staffRole,
        department: resolvedDepartment,
        branchId: resolvedBranchId,
        branchIds: effectiveBranchIds.length > 0 ? effectiveBranchIds : resolvedBranchId ? [resolvedBranchId] : [],
        academicLevel: resolvedLevel,
        confirmed: true,
      },
      201
    );
  } catch (dbErr) {
    await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => { });
    const classified = classifyServerError(dbErr, 'Failed to save staff profile and department.', 500);
    return jsonResponse({ error: classified.message }, classified.status);
  }
});
