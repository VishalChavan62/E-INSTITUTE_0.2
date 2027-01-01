// Supabase Edge Function: admin-hod-manager
// Handles privileged Admin operations on HOD Auth accounts cleanly server-side:
//   - create_hod: Creates verified Auth user + profile + hod + branch assignment atomically
//   - set_hod_status: Enables/disables Auth user ban + profile/hod status + audit trail
// Security: Verifies caller JWT + ADMIN role + ACTIVE status before using SUPABASE_SERVICE_ROLE_KEY.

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

function classifyServerError(err: unknown, fallback: string, defaultStatus = 500): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String((err as { message?: unknown })?.message ?? '');
  const code = String((err as { code?: unknown })?.code ?? '').toUpperCase();
  const statusHint = Number((err as { status?: unknown })?.status ?? 0);
  const lower = raw.toLowerCase();

  if (lower.includes('already') || code === '23505' || lower.includes('duplicate key') || statusHint === 409) {
    return { status: 409, message: 'An account or record with this email already exists.' };
  }
  if (lower.includes('too many') || lower.includes('rate limit') || statusHint === 429) {
    return { status: 429, message: 'Authentication provider rate limit reached. Wait a moment and retry.' };
  }
  if (code === '23503' || code === '23514' || code === '23502' || lower.includes('constraint')) {
    return { status: 409, message: 'Request conflicted with an existing database constraint.' };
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

const SAFE_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;
const IDEMPOTENCY_TTL_MS = 2 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 500;
const inFlightHodEmails = new Set<string>();
const inFlightHodBranchIds = new Set<string>();
const idempotencyResults = new Map<
  string,
  { status: number; body: Record<string, unknown>; expiresAt: number }
>();

function pruneIdempotencyCache(now: number): void {
  for (const [k, entry] of idempotencyResults.entries()) {
    if (entry.expiresAt <= now) idempotencyResults.delete(k);
  }
  while (idempotencyResults.size >= IDEMPOTENCY_MAX_ENTRIES) {
    const oldestKey = idempotencyResults.keys().next().value;
    if (!oldestKey) break;
    idempotencyResults.delete(oldestKey);
  }
}
const SAFE_TEXT_RE = /^[^<>\x00-\x1F\x7F]+$/;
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

function formatPostgrestValue(raw: string): string {
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (/^[A-Za-z0-9@._+-]+$/.test(cleaned)) return cleaned;
  return `"${cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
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

  // 1. Cryptographically verify caller session & ADMIN authorization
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

  if (
    profErr ||
    !callerProfile ||
    String(callerProfile.role ?? '').trim().toUpperCase() !== 'ADMIN' ||
    ['DISABLED', 'INACTIVE'].includes(String(callerProfile.account_status ?? 'ACTIVE').trim().toUpperCase())
  ) {
    return jsonResponse({ error: 'Forbidden: active Administrator role is required.' }, 403);
  }

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request payload.' }, 400);
  }

  const action = String(payload.action ?? '');

  // --------------------------------------------------------------------------
  // ACTION 1: CREATE NEW HOD WITH INITIAL PASSWORD & BRANCH ASSIGNMENT
  // --------------------------------------------------------------------------
  if (action === 'create_hod') {
    const name = String(payload.name ?? '').trim();
    const email = normalizeAndValidateEmail(payload.email) ?? '';
    const password = String(payload.password ?? '');
    const employeeId = payload.employeeId ? String(payload.employeeId).trim() : null;
    const branchId = payload.branchId ? String(payload.branchId).trim() : null;
    const groupCode = payload.groupCode ? String(payload.groupCode).trim().toUpperCase() : null;
    const accountStatus =
      String(payload.accountStatus ?? 'ACTIVE').toUpperCase() === 'DISABLED' ? 'DISABLED' : 'ACTIVE';
    const replaceExisting = Boolean(payload.replaceExisting);
    const mustChangePassword = payload.mustChangePassword !== false;

    if (name.length < 2 || name.length > 100 || !SAFE_TEXT_RE.test(name)) {
      return jsonResponse({ error: 'HOD full name must be 2–100 valid characters without HTML brackets.' }, 400);
    }
    if (!email) {
      return jsonResponse({ error: 'Please enter a valid email address (e.g., name@domain.com).' }, 400);
    }
    if (employeeId && (employeeId.length > 50 || !SAFE_TEXT_RE.test(employeeId))) {
      return jsonResponse({ error: 'Employee ID contains invalid characters or exceeds 50 characters.' }, 400);
    }
    if (branchId && groupCode) {
      return jsonResponse({ error: 'Provide either branchId or groupCode, not both.' }, 400);
    }
    if (branchId && !UUID_RE.test(branchId)) {
      return jsonResponse({ error: 'Invalid branch identifier format.' }, 400);
    }
    if (groupCode && !/^[A-Z0-9_-]{2,30}$/.test(groupCode)) {
      return jsonResponse({ error: 'Invalid department group code format.' }, 400);
    }

    const pwIssue = isStrongPassword(password, email);
    if (pwIssue) {
      return jsonResponse({ error: pwIssue }, 400);
    }

    const rawIdemKey = (req.headers.get('x-idempotency-key') ?? '').trim();
    const idemCacheKey =
      rawIdemKey && IDEMPOTENCY_KEY_RE.test(rawIdemKey)
        ? `${caller.id}:create_hod:${rawIdemKey}`
        : null;
    if (idemCacheKey) {
      const now = Date.now();
      const cached = idempotencyResults.get(idemCacheKey);
      if (cached && cached.expiresAt > now) {
        return jsonResponse({ ...cached.body, replayed: true }, cached.status);
      }
      if (cached) idempotencyResults.delete(idemCacheKey);
    }

    if (inFlightHodEmails.has(email)) {
      return jsonResponse(
        { error: 'An HOD creation request for this email is already in progress. Please wait.' },
        409
      );
    }
    const lockBranchId =
      branchId && accountStatus === 'ACTIVE' && !replaceExisting ? branchId : null;
    if (lockBranchId && inFlightHodBranchIds.has(lockBranchId)) {
      return jsonResponse(
        { error: 'Another active HOD assignment for this branch is already in progress. Please wait and refresh.' },
        409
      );
    }

    inFlightHodEmails.add(email);
    if (lockBranchId) inFlightHodBranchIds.add(lockBranchId);
    try {
      // Prevent duplicate accounts in profiles or hods before creating auth user
      const [{ data: existingProfile }, { data: existingHodEmail }] = await Promise.all([
        supabaseAdmin.from('profiles').select('id').ilike('email', email).maybeSingle(),
        supabaseAdmin.from('hods').select('id').ilike('email', email).maybeSingle(),
      ]);

      if (existingProfile || existingHodEmail) {
        return jsonResponse({ error: `An account with email "${email}" already exists.` }, 409);
      }

      let branchRow: { id: string; academic_level: string; branch_name: string; status: string } | null = null;
      let groupRow: { id: string; group_code: string; status: string } | null = null;
      if (groupCode) {
        const { data: gData, error: gErr } = await supabaseAdmin
          .from('department_groups')
          .select('id, group_code, status')
          .eq('group_code', groupCode)
          .maybeSingle();
        if (gErr || !gData) {
          return jsonResponse({ error: `Department group "${groupCode}" was not found.` }, 404);
        }
        if (gData.status !== 'ACTIVE') {
          return jsonResponse({ error: 'Cannot assign a new HOD to an inactive department group.' }, 400);
        }
        const { data: grpBranches, error: grpBrErr } = await supabaseAdmin
          .from('department_group_branches')
          .select('branch_id, branches:branch_id(id, branch_code, status)')
          .eq('group_id', gData.id);
        if (grpBrErr) {
          return jsonResponse({ error: `Unable to verify branch mappings for department group "${groupCode}".` }, 500);
        }
        const activeMapped = (Array.isArray(grpBranches) ? grpBranches : []).filter((row: any) => {
          const br = Array.isArray(row?.branches) ? row.branches[0] : row?.branches;
          return Boolean(br && String(br.status ?? '').toUpperCase() === 'ACTIVE');
        });
        if (activeMapped.length === 0) {
          return jsonResponse({ error: `Department group "${groupCode}" has no active branch mappings.` }, 400);
        }
        if (groupCode === 'DESH') {
          const hasLegacyDipDesh = activeMapped.some((row: any) => {
            const br = Array.isArray(row?.branches) ? row.branches[0] : row?.branches;
            return String(br?.branch_code ?? '').trim().toUpperCase() === 'DIP-DESH';
          });
          if (hasLegacyDipDesh) {
            return jsonResponse({ error: 'Security violation: DIP-DESH must not be mapped inside DESH Group.' }, 400);
          }
          if (activeMapped.length !== 11) {
            return jsonResponse(
              { error: `DESH Group must map exactly 11 active branches (5 Diploma + 6 Degree); found ${activeMapped.length}.` },
              400
            );
          }
        }
        groupRow = { id: String(gData.id), group_code: String(gData.group_code), status: String(gData.status) };
      } else if (branchId) {
        const { data: branchData, error: branchErr } = await supabaseAdmin
          .from('branches')
          .select('id, academic_level, branch_name, status')
          .eq('id', branchId)
          .maybeSingle();

        if (branchErr || !branchData) {
          return jsonResponse({ error: 'Selected branch was not found.' }, 404);
        }
        if (branchData.status !== 'ACTIVE') {
          return jsonResponse({ error: 'Cannot assign a new HOD to an inactive branch.' }, 400);
        }
        branchRow = branchData;

        if (accountStatus === 'ACTIVE') {
          const { data: activeOnBranch } = await supabaseAdmin
            .from('hods')
            .select('id, name')
            .eq('branch_id', branchId)
            .eq('account_status', 'ACTIVE')
            .maybeSingle();

          if (activeOnBranch && !replaceExisting) {
            return jsonResponse(
              {
                error: `${branchRow.academic_level} ${branchRow.branch_name} already has active HOD "${activeOnBranch.name}". Confirm branch reassignment to replace.`,
              },
              409
            );
          }
        }
      }

      // Create Auth user with verified email & metadata
      const { data: createdAuth, error: createAuthErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        app_metadata: { trusted_role: 'HOD' },
        user_metadata: {
          role: 'HOD',
          name,
          department: branchRow?.branch_name ?? undefined,
          must_change_password: mustChangePassword,
        },
      });

      if (createAuthErr || !createdAuth?.user) {
        const classified = classifyServerError(
          createAuthErr,
          'Unable to create authentication account.',
          400
        );
        return jsonResponse({ error: classified.message }, classified.status);
      }

      const newUserId = createdAuth.user.id;
      let createdHodId: string | null = null;

      try {
        if (accountStatus === 'DISABLED') {
          await supabaseAdmin.auth.admin.updateUserById(newUserId, { ban_duration: '876000h' });
        }

        if (branchRow && accountStatus === 'ACTIVE' && replaceExisting) {
          const { data: prevActive } = await supabaseAdmin
            .from('hods')
            .select('id')
            .eq('branch_id', branchRow.id)
            .eq('account_status', 'ACTIVE');

          for (const prev of prevActive ?? []) {
            await supabaseAdmin
              .from('hod_branch_assignments')
              .update({
                is_current: false,
                unassigned_at: new Date().toISOString(),
                unassigned_by: caller.id,
                notes: `Replaced by newly created HOD ${name}`,
              })
              .eq('hod_id', prev.id)
              .eq('is_current', true);

            await supabaseAdmin
              .from('hods')
              .update({
                branch_id: null,
                department: null,
                status_updated_at: new Date().toISOString(),
                status_updated_by: caller.id,
              })
              .eq('id', prev.id);

            await supabaseAdmin.from('hod_audit_logs').insert({
              hod_id: prev.id,
              action: 'BRANCH_REASSIGNED',
              branch_id: branchRow.id,
              actor_id: caller.id,
              actor_email: caller.email ?? callerProfile.email,
              details: { replaced_by_email: email },
            });
          }
        }

        const { error: upsertProfErr } = await supabaseAdmin.from('profiles').upsert(
          {
            id: newUserId,
            email,
            role: 'HOD',
            account_status: accountStatus,
            must_change_password: mustChangePassword,
            disabled_at: accountStatus === 'DISABLED' ? new Date().toISOString() : null,
            disabled_by: accountStatus === 'DISABLED' ? caller.id : null,
          },
          { onConflict: 'id' }
        );
        if (upsertProfErr) throw upsertProfErr;

        const { data: insertedHod, error: insertHodErr } = await supabaseAdmin
          .from('hods')
          .insert({
            user_id: newUserId,
            name,
            email,
            employee_id: employeeId,
            department: groupRow ? groupRow.group_code : (branchRow?.branch_name ?? null),
            academic_level: groupRow ? null : (branchRow?.academic_level ?? null),
            branch_id: groupRow ? null : (branchRow?.id ?? null),
            account_status: accountStatus,
            status_updated_at: new Date().toISOString(),
            status_updated_by: caller.id,
          })
          .select('id')
          .single();
        if (insertHodErr || !insertedHod) throw insertHodErr ?? new Error('HOD record creation failed.');
        createdHodId = insertedHod.id;

        if (groupRow) {
          const isActiveLink = accountStatus === 'ACTIVE';
          const { error: grpAssignErr } = await supabaseAdmin.from('hod_department_groups').insert({
            hod_id: insertedHod.id,
            group_id: groupRow.id,
            is_active: isActiveLink,
            suspended_with_hod: !isActiveLink,
            assigned_by: caller.id,
            notes: 'Initial group HOD creation via Admin portal',
          });
          if (grpAssignErr) throw grpAssignErr;
        } else if (branchRow && accountStatus === 'ACTIVE') {
          const { error: assignErr } = await supabaseAdmin.from('hod_branch_assignments').insert({
            hod_id: insertedHod.id,
            branch_id: branchRow.id,
            is_current: true,
            assigned_by: caller.id,
            notes: 'Initial HOD creation via Admin portal',
          });
          if (assignErr) throw assignErr;
        }

        await supabaseAdmin.from('hod_audit_logs').insert({
          hod_id: insertedHod.id,
          action: groupRow ? 'GROUP_ASSIGNED' : 'CREATED',
          branch_id: groupRow ? null : (branchRow?.id ?? null),
          actor_id: caller.id,
          actor_email: caller.email ?? callerProfile.email,
          details: {
            status: accountStatus,
            employee_id: employeeId,
            group_code: groupRow?.group_code ?? null,
            provisioned_via: 'edge_function',
          },
        });

        const successBody = { hodId: insertedHod.id, userId: newUserId, status: accountStatus, confirmed: true };
        if (idemCacheKey) {
          const now = Date.now();
          pruneIdempotencyCache(now);
          idempotencyResults.set(idemCacheKey, {
            status: 201,
            body: successBody,
            expiresAt: now + IDEMPOTENCY_TTL_MS,
          });
        }
        return jsonResponse(successBody, 201);
      } catch (dbErr) {
        // Rollback group/branch/hod/profile/auth records without calling .catch() on PostgREST PromiseLike builders
        if (createdHodId) {
          try { await supabaseAdmin.from('hod_department_groups').delete().eq('hod_id', createdHodId); } catch { /* best-effort rollback */ }
          try { await supabaseAdmin.from('hod_branch_assignments').delete().eq('hod_id', createdHodId); } catch { /* best-effort rollback */ }
          try { await supabaseAdmin.from('hods').delete().eq('id', createdHodId); } catch { /* best-effort rollback */ }
        }
        try { await supabaseAdmin.from('profiles').delete().eq('id', newUserId); } catch { /* best-effort rollback */ }
        try { await supabaseAdmin.auth.admin.deleteUser(newUserId); } catch { /* best-effort rollback */ }
        const classified = classifyServerError(dbErr, 'Database transaction failed during HOD creation.', 500);
        return jsonResponse({ error: classified.message }, classified.status);
      }
    } finally {
      inFlightHodEmails.delete(email);
      if (lockBranchId) inFlightHodBranchIds.delete(lockBranchId);
    }
  }

  // --------------------------------------------------------------------------
  // ACTION 2: ENABLE OR DISABLE HOD AUTH + PROFILE + AUDIT STATUS
  // --------------------------------------------------------------------------
  if (action === 'set_hod_status') {
    const hodId = String(payload.hodId ?? '').trim();
    const status = String(payload.status ?? '').trim().toUpperCase();
    const reason = payload.reason ? String(payload.reason).trim() : null;

    if (!hodId || !SAFE_ID_RE.test(hodId) || !['ACTIVE', 'DISABLED'].includes(status)) {
      return jsonResponse({ error: 'Valid hodId and status (ACTIVE or DISABLED) are required.' }, 400);
    }
    if (reason && (reason.length > 500 || !SAFE_TEXT_RE.test(reason))) {
      return jsonResponse({ error: 'Status reason contains invalid characters or exceeds 500 characters.' }, 400);
    }

    const { data: targetHod, error: targetErr } = await supabaseAdmin
      .from('hods')
      .select('id, user_id, name, email, branch_id, account_status')
      .eq('id', hodId)
      .maybeSingle();

    if (targetErr || !targetHod) {
      return jsonResponse({ error: 'Target HOD record not found.' }, 404);
    }

    if (targetHod.user_id === caller.id) {
      return jsonResponse({ error: 'Cannot disable your own active administrator session.' }, 400);
    }

    if (status === 'ACTIVE' && targetHod.branch_id) {
      const { data: branchConflict } = await supabaseAdmin
        .from('hods')
        .select('id, name')
        .eq('branch_id', targetHod.branch_id)
        .eq('account_status', 'ACTIVE')
        .neq('id', hodId)
        .maybeSingle();

      if (branchConflict) {
        return jsonResponse(
          {
            error: `Cannot re-enable HOD on this branch because "${branchConflict.name}" is currently active. Reassign branch first.`,
          },
          409
        );
      }
    }

    if (targetHod.user_id) {
      const { error: authUpdErr } = await supabaseAdmin.auth.admin.updateUserById(targetHod.user_id, {
        ban_duration: status === 'DISABLED' ? '876000h' : 'none',
      });
      if (authUpdErr) {
        return jsonResponse({ error: sanitizeServerError(authUpdErr, 'Failed to sync authentication account status.') }, 500);
      }
      if (status === 'DISABLED') {
        await revokeUserSessions(supabaseAdmin, targetHod.user_id);
      }
    }

    const nowIso = new Date().toISOString();
    const { error: updHodErr } = await supabaseAdmin
      .from('hods')
      .update({ account_status: status, status_updated_at: nowIso, status_updated_by: caller.id })
      .eq('id', hodId);
    if (updHodErr) {
      return jsonResponse({ error: sanitizeServerError(updHodErr, 'Failed to update HOD status record.') }, 500);
    }

    if (targetHod.user_id) {
      const { error: profErr } = await supabaseAdmin
        .from('profiles')
        .update({
          account_status: status,
          disabled_at: status === 'DISABLED' ? nowIso : null,
          disabled_by: status === 'DISABLED' ? caller.id : null,
        })
        .eq('id', targetHod.user_id);
      if (profErr) {
        return jsonResponse({ error: sanitizeServerError(profErr, 'Failed to sync HOD profile status.') }, 500);
      }
    } else {
      const escapedEmail = String(targetHod.email ?? '').replace(/[\\%_]/g, '\\$&');
      const { error: profErr } = await supabaseAdmin
        .from('profiles')
        .update({
          account_status: status,
          disabled_at: status === 'DISABLED' ? nowIso : null,
          disabled_by: status === 'DISABLED' ? caller.id : null,
        })
        .ilike('email', escapedEmail);
      if (profErr) {
        return jsonResponse({ error: sanitizeServerError(profErr, 'Failed to sync HOD profile status.') }, 500);
      }
    }

    if (status === 'DISABLED') {
      const { error: hbaErr } = await supabaseAdmin
        .from('hod_branch_assignments')
        .update({
          is_current: false,
          unassigned_at: nowIso,
          unassigned_by: caller.id,
          notes: reason || 'HOD disabled by Administrator',
        })
        .eq('hod_id', hodId)
        .eq('is_current', true);
      if (hbaErr) {
        return jsonResponse({ error: sanitizeServerError(hbaErr, 'Failed to close active HOD branch assignment.') }, 500);
      }
      const { error: hdgErr } = await supabaseAdmin
        .from('hod_department_groups')
        .update({
          is_active: false,
          suspended_with_hod: true,
          unassigned_at: nowIso,
          unassigned_by: caller.id,
          notes: reason || 'Suspended with disabled HOD account',
        })
        .eq('hod_id', hodId)
        .eq('is_active', true);
      if (hdgErr && !['PGRST205', '42P01', '42703'].includes(String(hdgErr.code ?? ''))) {
        return jsonResponse({ error: sanitizeServerError(hdgErr, 'Failed to suspend HOD group assignment.') }, 500);
      }
    } else if (targetHod.branch_id) {
      const { error: hbaInsErr } = await supabaseAdmin.from('hod_branch_assignments').insert({
        hod_id: hodId,
        branch_id: targetHod.branch_id,
        is_current: true,
        assigned_by: caller.id,
        notes: reason || 'HOD re-enabled by Administrator',
      });
      if (hbaInsErr && String(hbaInsErr.code ?? '') !== '23505') {
        return jsonResponse({ error: sanitizeServerError(hbaInsErr, 'Failed to restore HOD branch assignment.') }, 500);
      }
    } else {
      const { error: hdgRestErr } = await supabaseAdmin
        .from('hod_department_groups')
        .update({
          is_active: true,
          suspended_with_hod: false,
          unassigned_at: null,
          unassigned_by: null,
          notes: reason || 'Restored with re-enabled HOD account',
        })
        .eq('hod_id', hodId)
        .eq('is_active', false)
        .eq('suspended_with_hod', true);
      if (hdgRestErr && !['PGRST205', '42P01', '42703'].includes(String(hdgRestErr.code ?? ''))) {
        return jsonResponse({ error: sanitizeServerError(hdgRestErr, 'Failed to restore HOD group assignment.') }, 500);
      }
    }

    await supabaseAdmin.from('hod_audit_logs').insert({
      hod_id: hodId,
      action: status === 'ACTIVE' ? 'ACTIVATED' : 'DISABLED',
      branch_id: targetHod.branch_id,
      actor_id: caller.id,
      actor_email: caller.email ?? callerProfile.email,
      details: { reason, previous_status: targetHod.account_status },
    });

    return jsonResponse({ success: true, hodId, status }, 200);
  }

  // --------------------------------------------------------------------------
  // ACTION 3: CREATE GENERAL INSTITUTIONAL USER (ADMIN / USER CREATE)
  // --------------------------------------------------------------------------
  if (action === 'create_user') {
    const email = normalizeAndValidateEmail(payload.email) ?? '';
    const password = String(payload.password ?? '');
    const userRole = String(payload.role ?? '').trim().toUpperCase();
    const mustChangePassword = Boolean(payload.mustChangePassword);
    const staffName = payload.name ? String(payload.name).trim() : '';
    const staffDeptRaw = payload.department ? String(payload.department).trim() : '';
    const staffBranchIdRaw = payload.branchId ? String(payload.branchId).trim() : null;
    const requestedBranchIds = Array.isArray(payload.branchIds)
      ? Array.from(
        new Set(
          payload.branchIds
            .map((v: unknown) => String(v ?? '').trim())
            .filter((v: string) => SAFE_ID_RE.test(v))
        )
      )
      : [];
    const staffBranchId = staffBranchIdRaw || requestedBranchIds[0] || null;
    const effectiveBranchIds =
      userRole === 'FACULTY'
        ? Array.from(new Set([...requestedBranchIds, ...(staffBranchId && SAFE_ID_RE.test(staffBranchId) ? [staffBranchId] : [])]))
        : [];
    const staffLevelRaw = payload.academicLevel ? String(payload.academicLevel).trim().toUpperCase() : null;
    const staffEmpId = payload.employeeId ? String(payload.employeeId).trim() : null;
    const isStaffRole = userRole === 'FACULTY' || userRole === 'LAB_ASSISTANT';

    const ALLOWED_ROLES = [
      'ADMIN',
      'HOD',
      'FACULTY',
      'LAB_ASSISTANT',
      'STUDENT',
      'ACTIVITY_COORDINATOR',
      'TIME_TABLE_COORDINATOR',
      'PARENT',
    ];

    if (!email) {
      return jsonResponse({ error: 'Please enter a valid email address (e.g., name@domain.com).' }, 400);
    }
    if (!ALLOWED_ROLES.includes(userRole)) {
      return jsonResponse({ error: `Invalid institutional role "${userRole}".` }, 400);
    }
    if (isStaffRole && staffName && (staffName.length < 2 || staffName.length > 100 || !SAFE_TEXT_RE.test(staffName))) {
      return jsonResponse({ error: 'Staff full name must be 2–100 valid characters without HTML brackets.' }, 400);
    }
    if (staffBranchId && !SAFE_ID_RE.test(staffBranchId)) {
      return jsonResponse({ error: 'Invalid branch identifier format.' }, 400);
    }

    let resolvedDept = staffDeptRaw;
    let resolvedLevel = staffLevelRaw === 'DIPLOMA' || staffLevelRaw === 'DEGREE' ? staffLevelRaw : null;
    if (isStaffRole && staffBranchId) {
      const { data: branchData, error: branchErr } = await supabaseAdmin
        .from('branches')
        .select('id, branch_name, academic_level')
        .eq('id', staffBranchId)
        .maybeSingle();
      if (branchErr || !branchData) {
        return jsonResponse({ error: 'Selected department branch was not found.' }, 400);
      }
      resolvedDept = resolvedDept || String(branchData.branch_name ?? '').trim();
      resolvedLevel = String(branchData.academic_level ?? resolvedLevel ?? '').trim() || null;
    }

    let existingUid: string | null = null;
    let existingRole = '';
    let existingName: string | null = null;
    let existingPrimaryBranchId: string | null = null;
    let existingBranchIds: string[] = [];

    const { data: rpcExisting, error: rpcExistingErr } = await supabaseAdmin.rpc(
      'admin_resolve_existing_faculty_email',
      { p_email: email }
    );

    if (!rpcExistingErr && rpcExisting && typeof rpcExisting === 'object') {
      const row = rpcExisting as Record<string, unknown>;
      if (row.exists) {
        existingUid = row.user_id ? String(row.user_id) : row.faculty_id ? String(row.faculty_id) : null;
        existingRole = String(row.role ?? '').trim().toUpperCase();
        existingName = row.name ? String(row.name) : null;
        existingPrimaryBranchId = row.branch_id ? String(row.branch_id) : null;
        existingBranchIds = Array.isArray(row.assigned_branch_ids)
          ? row.assigned_branch_ids.map((v) => String(v ?? '').trim()).filter(Boolean)
          : [];
      }
    } else {
      const [{ data: existingProfile }, { data: existingFaculty }] = await Promise.all([
        supabaseAdmin.from('profiles').select('id, role').ilike('email', email).maybeSingle(),
        isStaffRole
          ? supabaseAdmin.from('faculty').select('id, name, branch_id').ilike('email', email).maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      if (existingProfile?.id || existingFaculty?.id) {
        existingUid = (existingFaculty?.id ?? existingProfile?.id) as string;
        existingRole = String(existingProfile?.role ?? (existingFaculty?.id ? 'FACULTY' : '')).trim().toUpperCase();
        existingName = existingFaculty?.name ? String(existingFaculty.name) : null;
        existingPrimaryBranchId = existingFaculty?.branch_id ? String(existingFaculty.branch_id) : null;
        if (existingFaculty?.id) {
          const { data: fbRows } = await supabaseAdmin
            .from('faculty_branches')
            .select('branch_id, status')
            .eq('faculty_id', existingUid);
          existingBranchIds = [
            ...((fbRows ?? [])
              .filter((r: { status?: string | null }) => String(r.status ?? 'ACTIVE').toUpperCase() === 'ACTIVE')
              .map((r: { branch_id?: string | null }) => String(r.branch_id ?? '').trim())),
            ...(existingPrimaryBranchId ? [existingPrimaryBranchId] : []),
          ].filter(Boolean);
        }
      }
    }

    if (existingUid) {
      if (userRole === 'FACULTY' && existingRole === 'FACULTY') {
        const existingSet = new Set(existingBranchIds);
        const newIds = effectiveBranchIds.filter((bid) => !existingSet.has(bid));
        if (effectiveBranchIds.length === 0 || newIds.length === 0) {
          return jsonResponse({ error: 'Faculty already assigned to this branch.' }, 409);
        }

        const mergedIds = Array.from(new Set([...existingBranchIds, ...effectiveBranchIds]));
        const primaryBid = existingPrimaryBranchId ?? staffBranchId ?? mergedIds[0];
        const displayName = existingName || staffName || email.split('@')[0];

        const [{ data: existingProfRow }, { data: existingFacRow }] = await Promise.all([
          supabaseAdmin.from('profiles').select('account_status').eq('id', existingUid).maybeSingle(),
          supabaseAdmin.from('faculty').select('department, academic_level, branch_id, employee_id, account_status').eq('id', existingUid).maybeSingle(),
        ]);

        const { error: pUpdErr } = await supabaseAdmin.from('profiles').upsert(
          {
            id: existingUid,
            email,
            role: 'FACULTY',
            account_status: existingProfRow?.account_status ?? 'ACTIVE',
          },
          { onConflict: 'id' }
        );
        if (pUpdErr) {
          return jsonResponse({ error: sanitizeServerError(pUpdErr, 'Failed to sync existing faculty profile.') }, 500);
        }

        const { error: fUpdErr } = await supabaseAdmin.from('faculty').upsert(
          {
            id: existingUid,
            name: displayName,
            email,
            department: existingFacRow?.department ?? (resolvedDept || null),
            academic_level: existingFacRow?.academic_level ?? resolvedLevel,
            branch_id: existingFacRow?.branch_id ?? primaryBid,
            employee_id: existingFacRow?.employee_id ?? staffEmpId,
            account_status: existingFacRow?.account_status ?? 'ACTIVE',
          },
          { onConflict: 'id' }
        );
        if (fUpdErr) {
          return jsonResponse({ error: sanitizeServerError(fUpdErr, 'Failed to sync existing faculty directory record.') }, 500);
        }

        const { error: assignErr } = await supabaseAdmin.rpc('admin_assign_faculty_branches', {
          p_faculty_id: existingUid,
          p_branch_ids: mergedIds,
          p_primary_branch_id: primaryBid,
        });
        if (assignErr) {
          for (const bid of mergedIds) {
            const { data: brRow } = await supabaseAdmin
              .from('branches')
              .select('id, branch_name, academic_level')
              .eq('id', bid)
              .maybeSingle();
            if (brRow) {
              const { error: fbErr } = await supabaseAdmin.from('faculty_branches').upsert(
                {
                  faculty_id: existingUid,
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
            userId: existingUid,
            email,
            role: 'FACULTY',
            staffSynced: true,
            branchIds: mergedIds,
            linkedExisting: true,
            confirmed: true,
          },
          200
        );
      }

      return jsonResponse({ error: `An account with email "${email}" already exists.` }, 409);
    }

    const pwIssue = isStrongPassword(password, email);
    if (pwIssue) {
      return jsonResponse({ error: pwIssue }, 400);
    }

    const { data: createdAuth, error: createAuthErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { trusted_role: userRole },
      user_metadata: {
        role: userRole,
        name: staffName || undefined,
        department: resolvedDept || undefined,
        must_change_password: mustChangePassword,
      },
    });

    if (createAuthErr || !createdAuth?.user) {
      const classified = classifyServerError(createAuthErr, 'Unable to create authentication account.', 400);
      return jsonResponse({ error: classified.message }, classified.status);
    }

    const newUserId = createdAuth.user.id;
    try {
      let finalizedAtomically = false;
      if (isStaffRole && staffName && resolvedDept) {
        const { error: atomicErr } = await supabaseAdmin.rpc('provision_finalize_staff_atomic', {
          p_user_id: newUserId,
          p_name: staffName,
          p_email: email,
          p_role: userRole,
          p_department: resolvedDept,
          p_branch_id: staffBranchId,
          p_academic_level: resolvedLevel,
          p_employee_id: staffEmpId,
          p_account_status: 'ACTIVE',
          p_must_change_password: mustChangePassword,
        });
        const atomicMissing =
          Boolean(atomicErr) &&
          (atomicErr?.code === 'PGRST202' ||
            atomicErr?.code === '42883' ||
            String(atomicErr?.message ?? '').toLowerCase().includes('provision_finalize_staff_atomic'));
        if (atomicErr && !atomicMissing) throw atomicErr;
        if (!atomicErr) finalizedAtomically = true;
      }

      if (!finalizedAtomically) {
        const { error: upsertProfErr } = await supabaseAdmin.from('profiles').upsert(
          {
            id: newUserId,
            email,
            role: userRole,
            account_status: 'ACTIVE',
            must_change_password: mustChangePassword,
          },
          { onConflict: 'id' }
        );
        if (upsertProfErr) throw upsertProfErr;

        if (isStaffRole && staffName) {
          const { error: upsertFacErr } = await supabaseAdmin.from('faculty').upsert(
            {
              id: newUserId,
              name: staffName,
              email,
              department: resolvedDept || null,
              academic_level: resolvedLevel,
              branch_id: staffBranchId,
              employee_id: staffEmpId,
              account_status: 'ACTIVE',
            },
            { onConflict: 'id' }
          );
          if (upsertFacErr) throw upsertFacErr;
        }
      }

      if (userRole === 'FACULTY' && staffName && effectiveBranchIds.length > 0) {
        const { error: assignErr } = await supabaseAdmin.rpc('admin_assign_faculty_branches', {
          p_faculty_id: newUserId,
          p_branch_ids: effectiveBranchIds,
          p_primary_branch_id: staffBranchId ?? effectiveBranchIds[0],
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
        { userId: newUserId, email, role: userRole, staffSynced: isStaffRole && Boolean(staffName), confirmed: true },
        201
      );
    } catch (dbErr) {
      await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => { });
      const classified = classifyServerError(dbErr, 'Database transaction failed during user creation.', 500);
      return jsonResponse({ error: classified.message }, classified.status);
    }
  }

  // --------------------------------------------------------------------------
  // ACTION 4: ADMIN RESET HOD TEMPORARY PASSWORD (FORCES PERSONAL SETUP)
  // --------------------------------------------------------------------------
  if (action === 'reset_hod_password') {
    const hodId = String(payload.hodId ?? '').trim();
    const newPassword = String(payload.password ?? '');
    const mustChangePassword = payload.mustChangePassword !== false;
    const actorEmail = (caller.email ?? callerProfile.email ?? '').trim().toLowerCase();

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
          actor_email: actorEmail || null,
          actor_role: 'ADMIN',
          target_user_id: params.targetUserId ?? null,
          target_email: params.targetEmail ? String(params.targetEmail).toLowerCase() : null,
          target_role: params.targetRole ?? 'HOD',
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

    if (!hodId || !UUID_RE.test(hodId)) {
      return jsonResponse({ error: 'Valid HOD record identifier is required.' }, 400);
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

    const { data: targetHod, error: targetHodErr } = await supabaseAdmin
      .from('hods')
      .select('id, user_id, name, email, department, branch_id, academic_level, account_status')
      .eq('id', hodId)
      .maybeSingle();

    if (targetHodErr || !targetHod) {
      await recordAudit({ status: 'FAILED', reason: 'Target HOD record not found.' });
      return jsonResponse({ error: 'Target HOD record was not found.' }, 404);
    }

    let targetProfile: { id: string; email: string; role: string } | null = null;
    if (targetHod.user_id) {
      const { data: pById } = await supabaseAdmin
        .from('profiles')
        .select('id, email, role')
        .eq('id', targetHod.user_id)
        .maybeSingle();
      if (pById) targetProfile = pById as { id: string; email: string; role: string };
    }
    if (!targetProfile && targetHod.email) {
      const { data: pByEmail } = await supabaseAdmin
        .from('profiles')
        .select('id, email, role')
        .ilike('email', String(targetHod.email).trim().toLowerCase())
        .maybeSingle();
      if (pByEmail) targetProfile = pByEmail as { id: string; email: string; role: string };
    }

    if (!targetProfile) {
      await recordAudit({
        targetEmail: targetHod.email,
        branchId: targetHod.branch_id,
        department: targetHod.department,
        status: 'FAILED',
        reason: 'Target HOD auth profile missing.',
      });
      return jsonResponse({ error: 'Authentication profile for this HOD account was not found.' }, 404);
    }

    const actualTargetRole = String(targetProfile.role ?? '').trim().toUpperCase();
    if (actualTargetRole !== 'HOD') {
      await recordAudit({
        targetUserId: targetProfile.id,
        targetEmail: targetProfile.email,
        targetRole: actualTargetRole || 'UNKNOWN',
        branchId: targetHod.branch_id,
        department: targetHod.department,
        status: 'DENIED',
        reason: `Role mismatch: expected HOD, found ${actualTargetRole}`,
      });
      return jsonResponse({ error: 'Forbidden: target user is not an HOD account.' }, 403);
    }

    if (targetProfile.id === caller.id) {
      await recordAudit({
        targetUserId: targetProfile.id,
        targetEmail: targetProfile.email,
        targetRole: 'HOD',
        status: 'DENIED',
        reason: 'Self password reset via admin tool rejected.',
      });
      return jsonResponse({ error: 'Use Set Personal Password to change your own password.' }, 400);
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
        role: 'HOD',
        must_change_password: mustChangePassword,
      },
    });

    if (updAuthErr) {
      await recordAudit({
        targetUserId: targetProfile.id,
        targetEmail: targetProfile.email,
        branchId: targetHod.branch_id,
        department: targetHod.department,
        status: 'FAILED',
        reason: 'Auth update failed.',
      });
      return jsonResponse(
        { error: sanitizeServerError(updAuthErr, 'Unable to update HOD password in authentication provider.') },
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
        branchId: targetHod.branch_id,
        department: targetHod.department,
        status: 'FAILED',
        reason: 'Failed to update must_change_password flag.',
      });
      return jsonResponse({ error: 'Password updated, but profile security flag could not be saved.' }, 500);
    }

    await revokeUserSessions(supabaseAdmin, targetProfile.id);

    if (!targetHod.user_id) {
      await supabaseAdmin.from('hods').update({ user_id: targetProfile.id }).eq('id', targetHod.id);
    }

    try {
      await supabaseAdmin.from('hod_audit_logs').insert({
        hod_id: targetHod.id,
        action: 'PASSWORD_RESET',
        branch_id: targetHod.branch_id,
        actor_id: caller.id,
        actor_email: actorEmail || null,
        details: { via: 'edge_function', must_change_password: mustChangePassword },
      });
    } catch {
      // Preserve success if legacy audit insert fails
    }

    await recordAudit({
      targetUserId: targetProfile.id,
      targetEmail: targetProfile.email,
      branchId: targetHod.branch_id,
      department: targetHod.department,
      status: 'SUCCESS',
    });

    return jsonResponse(
      {
        success: true,
        hodId: targetHod.id,
        userId: targetProfile.id,
        email: targetProfile.email,
        mustChangePassword,
        confirmed: true,
      },
      200
    );
  }

  // --------------------------------------------------------------------------
  // ACTION 5: ATOMIC ADMIN ACCOUNT UPDATE (EMAIL + ROLE + SESSION REVOCATION)
  // --------------------------------------------------------------------------
  if (action === 'update_user_account') {
    const targetUserId = String(payload.targetUserId ?? '').trim();
    const newEmail = normalizeAndValidateEmail(payload.email) ?? '';
    const newRole = String(payload.role ?? '').trim().toUpperCase();

    const ALLOWED_EDIT_ROLES = [
      'ADMIN',
      'HOD',
      'FACULTY',
      'LAB_ASSISTANT',
      'STUDENT',
      'ACTIVITY_COORDINATOR',
      'TIME_TABLE_COORDINATOR',
      'PARENT',
    ];

    if (!targetUserId || !UUID_RE.test(targetUserId)) {
      return jsonResponse({ error: 'Valid user identifier is required.' }, 400);
    }
    if (!newEmail) {
      return jsonResponse({ error: 'Please enter a valid email address (e.g., name@domain.com).' }, 400);
    }
    if (!ALLOWED_EDIT_ROLES.includes(newRole)) {
      return jsonResponse({ error: `Invalid institutional role "${newRole}".` }, 400);
    }

    const { data: targetProfile, error: tpErr } = await supabaseAdmin
      .from('profiles')
      .select('id, email, role')
      .eq('id', targetUserId)
      .maybeSingle();

    if (tpErr || !targetProfile) {
      return jsonResponse({ error: 'Target user profile was not found.' }, 404);
    }

    const emailChanged = String(targetProfile.email ?? '').trim().toLowerCase() !== newEmail;
    const roleChanged = String(targetProfile.role ?? '').trim().toUpperCase() !== newRole;

    if (targetUserId === caller.id && newRole !== 'ADMIN') {
      return jsonResponse({ error: 'You cannot remove your own Administrator role.' }, 400);
    }

    if (emailChanged) {
      const escapedNewEmail = newEmail.replace(/[\\%_]/g, '\\$&');
      const { data: emailConflict } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .ilike('email', escapedNewEmail)
        .neq('id', targetUserId)
        .maybeSingle();
      if (emailConflict?.id) {
        return jsonResponse({ error: `Email "${newEmail}" is already assigned to another account.` }, 409);
      }
    }

    let existingMeta: Record<string, unknown> = {};
    let existingAppMeta: Record<string, unknown> = {};
    try {
      const { data: authLookup } = await supabaseAdmin.auth.admin.getUserById(targetUserId);
      if (authLookup?.user?.user_metadata && typeof authLookup.user.user_metadata === 'object') {
        existingMeta = authLookup.user.user_metadata as Record<string, unknown>;
      }
      if (authLookup?.user?.app_metadata && typeof authLookup.user.app_metadata === 'object') {
        existingAppMeta = authLookup.user.app_metadata as Record<string, unknown>;
      }
    } catch {
      existingMeta = {};
      existingAppMeta = {};
    }

    const { error: authUpdErr } = await supabaseAdmin.auth.admin.updateUserById(targetUserId, {
      email: newEmail,
      email_confirm: true,
      app_metadata: {
        ...existingAppMeta,
        trusted_role: newRole,
      },
      user_metadata: {
        ...existingMeta,
        role: newRole,
      },
    });
    if (authUpdErr) {
      const classified = classifyServerError(authUpdErr, 'Unable to synchronize account credentials.', 400);
      return jsonResponse({ error: classified.message }, classified.status);
    }

    const { error: profUpdErr } = await supabaseAdmin
      .from('profiles')
      .update({ email: newEmail, role: newRole })
      .eq('id', targetUserId);
    if (profUpdErr) {
      const classified = classifyServerError(profUpdErr, 'Failed to update user profile record.', 500);
      return jsonResponse({ error: classified.message }, classified.status);
    }

    // Close active HOD branch/group assignments if demoted away from HOD (match user_id OR legacy email)
    const oldRole = String(targetProfile.role ?? '').trim().toUpperCase();
    if (oldRole === 'HOD' && newRole !== 'HOD') {
      const oldEmailEsc = String(targetProfile.email ?? '').trim().toLowerCase().replace(/[\\%_]/g, '\\$&');
      const { data: demotedByUid } = await supabaseAdmin
        .from('hods')
        .select('id')
        .eq('user_id', targetUserId);
      const { data: demotedByEmail } = oldEmailEsc
        ? await supabaseAdmin.from('hods').select('id').ilike('email', oldEmailEsc)
        : { data: [] };
      const demotedIds = Array.from(
        new Set([...(demotedByUid ?? []), ...(demotedByEmail ?? [])].map((r: any) => String(r.id)).filter(Boolean))
      );
      const nowIso = new Date().toISOString();
      for (const hid of demotedIds) {
        const { error: hUpdErr } = await supabaseAdmin
          .from('hods')
          .update({ account_status: 'DISABLED', branch_id: null, department: null, academic_level: null, status_updated_at: nowIso, status_updated_by: caller.id })
          .eq('id', hid);
        if (hUpdErr) return jsonResponse({ error: 'Role updated, but failed to deactivate HOD record.' }, 500);
        const { error: bUpdErr } = await supabaseAdmin
          .from('hod_branch_assignments')
          .update({ is_current: false, unassigned_at: nowIso, unassigned_by: caller.id, notes: `Role changed to ${newRole}` })
          .eq('hod_id', hid)
          .eq('is_current', true);
        if (bUpdErr) return jsonResponse({ error: 'Role updated, but failed to close HOD branch assignment.' }, 500);
        const { error: gUpdErr } = await supabaseAdmin
          .from('hod_department_groups')
          .update({ is_active: false, suspended_with_hod: false, unassigned_at: nowIso, unassigned_by: caller.id, notes: `Role changed to ${newRole}` })
          .eq('hod_id', hid)
          .eq('is_active', true);
        if (gUpdErr) return jsonResponse({ error: 'Role updated, but failed to close HOD department group assignment.' }, 500);
        try {
          await supabaseAdmin.from('hod_audit_logs').insert({
            hod_id: hid,
            action: 'DISABLED',
            branch_id: null,
            actor_id: caller.id,
            actor_email: caller.email ?? callerProfile.email,
            details: { reason: `Role changed to ${newRole}` },
          });
        } catch { /* non-fatal audit log */ }
      }
    }

    if (emailChanged || roleChanged) {
      await revokeUserSessions(supabaseAdmin, targetUserId);
    }

    return jsonResponse({
      success: true,
      userId: targetUserId,
      email: newEmail,
      role: newRole,
      sessionsRevoked: emailChanged || roleChanged,
    });
  }

  return jsonResponse({ error: `Unsupported action "${action}".` }, 400);
});
