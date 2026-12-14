// Supabase Edge Function: hod-staff-manager
// Handles privileged HOD/Admin provisioning of Faculty & Lab Assistant Auth accounts:
//   - Verifies caller JWT + active HOD (branch-scoped) or ADMIN role
//   - Creates verified Auth user with email_confirm: true & exact set password
//   - Atomically populates public.profiles and public.faculty with branch metadata
//   - Never touches caller's browser session and never stores plaintext passwords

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
    return 'An account or record with these details already exists.';
  }
  if (lower.includes('password') && (lower.includes('weak') || lower.includes('short') || lower.includes('character'))) {
    return 'Password does not meet security requirements.';
  }
  if (lower.includes('invalid') && lower.includes('email')) {
    return 'A valid institutional email address is required.';
  }
  return fallback;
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
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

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

  if (profErr || !callerProfile || callerStatus === 'DISABLED' || !['ADMIN', 'HOD'].includes(callerRole)) {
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
      const { data: rlSec } = await supabaseAdmin.rpc('password_reset_rl_check_and_bump', {
        p_bucket: `reset_actor:${caller.id}`,
        p_max_attempts: 10,
        p_window_seconds: 300,
        p_lock_seconds: 300,
      });
      if (typeof rlSec === 'number' && rlSec > 0) {
        await recordAudit({ status: 'DENIED', reason: `Rate limited (${rlSec}s)` });
        return jsonResponse(
          { error: `Too many password reset attempts. Please try again in ${rlSec} seconds.` },
          429
        );
      }
    } catch {
      // Optional rate-limit RPC before 030 is applied
    }

    // Resolve caller HOD canonical branch strictly from DB (never trust frontend payload branch)
    let hodDept = '';
    let hodBranchId: string | null = null;
    let hodLevel: string | null = null;

    if (callerRole === 'HOD') {
      const hodOrFilter = callerEmail
        ? `user_id.eq.${formatPostgrestValue(caller.id)},email.ilike.${formatPostgrestValue(callerEmail)}`
        : `user_id.eq.${formatPostgrestValue(caller.id)}`;
      const { data: hodRow } = await supabaseAdmin
        .from('hods')
        .select('id, department, branch_id, academic_level, account_status')
        .or(hodOrFilter)
        .limit(1)
        .maybeSingle();

      if (!hodRow || String(hodRow.account_status ?? 'ACTIVE').trim().toUpperCase() === 'DISABLED') {
        await recordAudit({ status: 'DENIED', reason: 'Caller HOD profile missing or disabled.' });
        return jsonResponse({ error: 'Forbidden: HOD profile is disabled or missing.' }, 403);
      }

      hodDept = String(hodRow.department ?? '').trim();
      hodBranchId = (hodRow.branch_id as string | null) ?? null;
      hodLevel = (hodRow.academic_level as string | null) ?? null;

      if (hodBranchId) {
        const { data: br } = await supabaseAdmin
          .from('branches')
          .select('branch_name, academic_level')
          .eq('id', hodBranchId)
          .maybeSingle();
        if (br?.branch_name) {
          hodDept = String(br.branch_name).trim();
          hodLevel = String(br.academic_level ?? hodLevel ?? '').trim() || null;
        }
      }

      if (!hodDept && !hodBranchId) {
        await recordAudit({ status: 'DENIED', reason: 'HOD has no assigned branch.' });
        return jsonResponse({ error: 'Your HOD profile does not have an assigned branch.' }, 403);
      }
    }

    // Fetch target staff record strictly from faculty directory
    const { data: targetFac, error: facErr } = await supabaseAdmin
      .from('faculty')
      .select('id, name, email, department, branch_id, academic_level, account_status')
      .eq('id', staffId)
      .maybeSingle();

    if (facErr || !targetFac) {
      await recordAudit({ status: 'FAILED', reason: 'Target faculty record not found.' });
      return jsonResponse({ error: 'Target faculty member record was not found.' }, 404);
    }

    // Strict branch + course-level ownership verification for HOD requests
    if (callerRole === 'HOD') {
      const facBranchId = (targetFac.branch_id as string | null) ?? null;
      const facLevel = targetFac.academic_level ? String(targetFac.academic_level).trim().toUpperCase() : null;
      const facDept = String(targetFac.department ?? '').trim().toLowerCase();
      const hodNormLevel = hodLevel ? hodLevel.trim().toUpperCase() : null;

      let branchAuthorized = false;
      if (facBranchId && hodBranchId) {
        branchAuthorized = facBranchId === hodBranchId;
      } else if (facDept && hodDept && facDept === hodDept.toLowerCase()) {
        branchAuthorized = !facLevel || !hodNormLevel || facLevel === hodNormLevel;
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
    }

    // Resolve target Auth profile and verify permitted role (never ADMIN / HOD / STUDENT)
    let targetProfile: { id: string; email: string; role: string } | null = null;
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

    if (!targetProfile) {
      await recordAudit({
        targetEmail: targetFac.email,
        branchId: targetFac.branch_id,
        department: targetFac.department,
        status: 'FAILED',
        reason: 'Target faculty authentication profile missing.',
      });
      return jsonResponse({ error: 'Authentication profile for this staff account was not found.' }, 404);
    }

    const actualTargetRole = String(targetProfile.role ?? '').trim().toUpperCase();
    if (!['FACULTY', 'LAB_ASSISTANT'].includes(actualTargetRole)) {
      await recordAudit({
        targetUserId: targetProfile.id,
        targetEmail: targetProfile.email,
        targetRole: actualTargetRole || 'UNKNOWN',
        branchId: targetFac.branch_id,
        department: targetFac.department,
        status: 'DENIED',
        reason: `Role mismatch: cannot reset ${actualTargetRole} via staff endpoint.`,
      });
      return jsonResponse(
        { error: 'Forbidden: target account role is not eligible for faculty password reset.' },
        403
      );
    }

    if (targetProfile.id === caller.id) {
      await recordAudit({
        targetUserId: targetProfile.id,
        targetEmail: targetProfile.email,
        targetRole: actualTargetRole,
        status: 'DENIED',
        reason: 'Self password reset rejected.',
      });
      return jsonResponse({ error: 'Use Set Personal Password to change your own account password.' }, 400);
    }

    const pwIssue = isStrongPassword(newPassword, targetProfile.email);
    if (pwIssue) {
      return jsonResponse({ error: pwIssue }, 400);
    }

    let existingMeta: Record<string, unknown> = {};
    try {
      const { data: authLookup } = await supabaseAdmin.auth.admin.getUserById(targetProfile.id);
      if (authLookup?.user?.user_metadata && typeof authLookup.user.user_metadata === 'object') {
        existingMeta = authLookup.user.user_metadata as Record<string, unknown>;
      }
    } catch {
      existingMeta = {};
    }

    const { error: updAuthErr } = await supabaseAdmin.auth.admin.updateUserById(targetProfile.id, {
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
        targetUserId: targetProfile.id,
        targetEmail: targetProfile.email,
        targetRole: actualTargetRole,
        branchId: targetFac.branch_id,
        department: targetFac.department,
        status: 'FAILED',
        reason: 'Auth update failed.',
      });
      return jsonResponse(
        { error: sanitizeServerError(updAuthErr, 'Unable to update staff password in authentication provider.') },
        500
      );
    }

    const { error: updProfErr } = await supabaseAdmin
      .from('profiles')
      .update({ must_change_password: mustChangePassword })
      .eq('id', targetProfile.id);

    if (updProfErr) {
      await recordAudit({
        targetUserId: targetProfile.id,
        targetEmail: targetProfile.email,
        targetRole: actualTargetRole,
        branchId: targetFac.branch_id,
        department: targetFac.department,
        status: 'FAILED',
        reason: 'Failed to update must_change_password flag.',
      });
      return jsonResponse({ error: 'Password updated, but profile security flag could not be saved.' }, 500);
    }

    await recordAudit({
      targetUserId: targetProfile.id,
      targetEmail: targetProfile.email,
      targetRole: actualTargetRole,
      branchId: targetFac.branch_id,
      department: targetFac.department,
      status: 'SUCCESS',
    });

    return jsonResponse(
      {
        success: true,
        staffId: targetFac.id,
        userId: targetProfile.id,
        email: targetProfile.email,
        role: actualTargetRole,
        department: targetFac.department,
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
  const email = String(payload.email ?? '').trim().toLowerCase();
  const password = String(payload.password ?? '');
  const staffRole = String(payload.staffRole ?? 'FACULTY').trim().toUpperCase();
  const requestedDept = String(payload.department ?? '').trim();
  const mobile = payload.mobile ? String(payload.mobile).trim() : '';

  if (name.length < 2 || name.length > 100 || !SAFE_TEXT_RE.test(name)) {
    return jsonResponse({ error: 'Full name must be 2–100 valid characters without HTML brackets.' }, 400);
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ error: 'A valid institutional email address is required.' }, 400);
  }
  if (!['FACULTY', 'LAB_ASSISTANT'].includes(staffRole)) {
    return jsonResponse({ error: 'Invalid staff role. Allowed: FACULTY or LAB_ASSISTANT.' }, 400);
  }
  if (requestedDept && (requestedDept.length > 100 || !SAFE_TEXT_RE.test(requestedDept))) {
    return jsonResponse({ error: 'Department name contains invalid characters or exceeds 100 characters.' }, 400);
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
  let resolvedBranchId: string | null = null;
  let resolvedLevel: string | null = null;

  if (callerRole === 'HOD') {
    const callerEmail = (caller.email ?? callerProfile.email ?? '').trim().toLowerCase();
    const hodOrFilter = callerEmail
      ? `user_id.eq.${formatPostgrestValue(caller.id)},email.ilike.${formatPostgrestValue(callerEmail)}`
      : `user_id.eq.${formatPostgrestValue(caller.id)}`;
    const { data: hodRow } = await supabaseAdmin
      .from('hods')
      .select('id, department, branch_id, academic_level, account_status')
      .or(hodOrFilter)
      .limit(1)
      .maybeSingle();

    if (!hodRow || String(hodRow.account_status ?? 'ACTIVE').trim().toUpperCase() === 'DISABLED') {
      return jsonResponse({ error: 'Forbidden: HOD profile is disabled or missing.' }, 403);
    }

    let hodDept = String(hodRow.department ?? '').trim();
    resolvedBranchId = (hodRow.branch_id as string | null) ?? null;
    resolvedLevel = (hodRow.academic_level as string | null) ?? null;

    if (resolvedBranchId) {
      const { data: br } = await supabaseAdmin
        .from('branches')
        .select('branch_name, academic_level')
        .eq('id', resolvedBranchId)
        .maybeSingle();
      if (br?.branch_name) {
        hodDept = String(br.branch_name).trim();
        resolvedLevel = String(br.academic_level ?? resolvedLevel ?? '').trim() || null;
      }
    }

    if (!hodDept) {
      return jsonResponse({ error: 'Your HOD profile does not have an assigned department.' }, 403);
    }
    if (requestedDept && requestedDept.toLowerCase() !== hodDept.toLowerCase()) {
      return jsonResponse(
        { error: `Access denied: HOD for ${hodDept} cannot provision staff in department "${requestedDept}".` },
        403
      );
    }
    resolvedDepartment = hodDept;
  }

  if (!resolvedDepartment) {
    return jsonResponse({ error: 'Department is required.' }, 400);
  }

  // 3. Duplicate guard across profiles & faculty
  const [{ data: existingProfile }, { data: existingFaculty }] = await Promise.all([
    supabaseAdmin.from('profiles').select('id').ilike('email', email).maybeSingle(),
    supabaseAdmin.from('faculty').select('id').ilike('email', email).maybeSingle(),
  ]);

  if (existingProfile || existingFaculty) {
    return jsonResponse({ error: `An account with email "${email}" already exists.` }, 409);
  }

  // 4. Create verified Auth account (email_confirm: true ensures immediate signInWithPassword works)
  const { data: createdAuth, error: createAuthErr } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      name,
      role: staffRole,
      department: resolvedDepartment,
      mobile: mobile || undefined,
    },
  });

  if (createAuthErr || !createdAuth?.user) {
    const rawMsg = createAuthErr?.message || '';
    const statusCode = rawMsg.toLowerCase().includes('already') ? 409 : 400;
    return jsonResponse({ error: sanitizeServerError(createAuthErr, 'Unable to create authentication account.') }, statusCode);
  }

  const newUserId = createdAuth.user.id;

  try {
    const { error: upsertProfErr } = await supabaseAdmin.from('profiles').upsert(
      {
        id: newUserId,
        email,
        role: staffRole,
        account_status: 'ACTIVE',
        must_change_password: false,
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
        account_status: 'ACTIVE',
      },
      { onConflict: 'id' }
    );
    if (upsertFacErr) throw upsertFacErr;

    return jsonResponse(
      {
        userId: newUserId,
        email,
        role: staffRole,
        department: resolvedDepartment,
        confirmed: true,
      },
      201
    );
  } catch (dbErr) {
    await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => {});
    return jsonResponse({ error: sanitizeServerError(dbErr, 'Failed to save staff profile and department.') }, 500);
  }
});
