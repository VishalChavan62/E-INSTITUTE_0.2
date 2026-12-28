import { createClient } from '@supabase/supabase-js';

export type SupabaseConfigIssueCode =
  | 'MISSING_ENV_VARS'
  | 'MISSING_URL'
  | 'INVALID_URL'
  | 'UNSAFE_URL_PROTOCOL'
  | 'PLACEHOLDER_URL'
  | 'MISSING_ANON_KEY'
  | 'INVALID_ANON_KEY'
  | 'FORBIDDEN_SECRET_KEY';

export interface SupabaseConfigDiagnostics {
  configured: boolean;
  urlExists: boolean;
  anonKeyExists: boolean;
  urlValid: boolean;
  anonKeyValid: boolean;
  usesPlaceholderConfig: boolean;
  issueCode: SupabaseConfigIssueCode | null;
  diagnostic: string | null;
  buildMode: string;
}

const PLACEHOLDER_HOST_RE = /^(placeholder\.supabase\.co|your-project-ref\.supabase\.co|.*\.invalid)$/i;
const PLACEHOLDER_KEYS = new Set([
  'placeholder-anon-key',
  'your-supabase-publishable-or-anon-key',
  'unconfigured-anon-key',
]);

/**
 * Normalizes build-time Vite env values safely by trimming whitespace and stripping
 * matching outer single/double quotes (which Vercel UI fields do not strip automatically).
 */
export function normalizeEnvValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let val = raw.trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1).trim();
  }
  return val;
}

/**
 * Validates that a normalized Supabase URL is HTTPS (or localhost/127.0.0.1 HTTP for local dev)
 * and is not a placeholder example domain.
 */
export function isSafeSupabaseEndpoint(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (PLACEHOLDER_HOST_RE.test(parsed.hostname)) return false;
    return (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
    );
  } catch {
    return false;
  }
}

export interface SupabaseConfigValidationResult {
  configured: boolean;
  url: string;
  anonKey: string;
  urlExists: boolean;
  anonKeyExists: boolean;
  urlValid: boolean;
  anonKeyValid: boolean;
  containsPlaceholderConfig: boolean;
  issueCode: SupabaseConfigIssueCode | null;
  diagnostic: string | null;
}

/**
 * Validates `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` without revealing secret values.
 */
export function validateSupabaseConfig(
  rawUrl: unknown,
  rawAnonKey: unknown
): SupabaseConfigValidationResult {
  const cleanUrlRaw = normalizeEnvValue(rawUrl).replace(/\/+$/, '');
  const cleanKey = normalizeEnvValue(rawAnonKey);
  const urlExists = Boolean(cleanUrlRaw);
  const anonKeyExists = Boolean(cleanKey);

  let parsedUrl: URL | null = null;
  let urlHasPlaceholderHost = false;
  let urlValid = false;
  if (cleanUrlRaw) {
    try {
      parsedUrl = new URL(cleanUrlRaw);
      urlHasPlaceholderHost = PLACEHOLDER_HOST_RE.test(parsedUrl.hostname);
      const isAllowedProtocol =
        parsedUrl.protocol === 'https:' ||
        (parsedUrl.protocol === 'http:' &&
          (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1'));
      urlValid = !urlHasPlaceholderHost && isAllowedProtocol;
    } catch {
      parsedUrl = null;
    }
  }

  const isLegacyServiceRoleJwt = (token: string): boolean => {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    try {
      const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
      const decoded = typeof atob === 'function' ? atob(padded) : '';
      if (!decoded) return false;
      const payload = JSON.parse(decoded) as { role?: unknown };
      return String(payload?.role ?? '').trim().toLowerCase() === 'service_role';
    } catch {
      return false;
    }
  };

  const keyIsPlaceholder = Boolean(cleanKey && PLACEHOLDER_KEYS.has(cleanKey.toLowerCase()));
  const keyIsForbiddenSecret = Boolean(
    cleanKey && (cleanKey.startsWith('sb_secret_') || isLegacyServiceRoleJwt(cleanKey))
  );
  const anonKeyValid = Boolean(
    cleanKey && !keyIsPlaceholder && !keyIsForbiddenSecret && cleanKey.length > 20
  );
  const containsPlaceholderConfig = urlHasPlaceholderHost || keyIsPlaceholder;

  const fail = (issueCode: SupabaseConfigIssueCode, diagnostic: string): SupabaseConfigValidationResult => ({
    configured: false,
    url: '',
    anonKey: '',
    urlExists,
    anonKeyExists,
    urlValid,
    anonKeyValid,
    containsPlaceholderConfig,
    issueCode,
    diagnostic,
  });

  const checks: Array<[boolean, SupabaseConfigIssueCode, string]> = [
    [!urlExists && !anonKeyExists, 'MISSING_ENV_VARS', 'Missing VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY at build time'],
    [!urlExists, 'MISSING_URL', 'Missing VITE_SUPABASE_URL at build time'],
    [!parsedUrl, 'INVALID_URL', 'Invalid VITE_SUPABASE_URL format'],
    [urlHasPlaceholderHost, 'PLACEHOLDER_URL', 'Placeholder VITE_SUPABASE_URL configured'],
    [!urlValid, 'UNSAFE_URL_PROTOCOL', 'VITE_SUPABASE_URL must use HTTPS'],
    [!anonKeyExists, 'MISSING_ANON_KEY', 'Missing VITE_SUPABASE_ANON_KEY at build time'],
    [keyIsForbiddenSecret, 'FORBIDDEN_SECRET_KEY', 'Secret key cannot be used in VITE_SUPABASE_ANON_KEY'],
    [!anonKeyValid, 'INVALID_ANON_KEY', 'Invalid or placeholder VITE_SUPABASE_ANON_KEY'],
  ];

  for (const [invalid, code, message] of checks) {
    if (invalid) return fail(code, message);
  }

  return {
    configured: true,
    url: `${parsedUrl!.origin}${parsedUrl!.pathname === '/' ? '' : parsedUrl!.pathname.replace(/\/+$/, '')}`,
    anonKey: cleanKey,
    urlExists: true,
    anonKeyExists: true,
    urlValid: true,
    anonKeyValid: true,
    containsPlaceholderConfig: false,
    issueCode: null,
    diagnostic: null,
  };
}

const resolvedConfig = validateSupabaseConfig(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY
);

export const isSupabaseConfigured = resolvedConfig.configured;
export const supabaseConfigIssueCode = resolvedConfig.issueCode;
export const supabaseConfigDiagnostic = resolvedConfig.diagnostic;
export const supabaseConfigDiagnostics: SupabaseConfigDiagnostics = {
  configured: resolvedConfig.configured,
  urlExists: resolvedConfig.urlExists,
  anonKeyExists: resolvedConfig.anonKeyExists,
  urlValid: resolvedConfig.urlValid,
  anonKeyValid: resolvedConfig.anonKeyValid,
  usesPlaceholderConfig: resolvedConfig.containsPlaceholderConfig || !resolvedConfig.configured,
  issueCode: resolvedConfig.issueCode,
  diagnostic: resolvedConfig.diagnostic,
  buildMode: import.meta.env.MODE,
};

if (!resolvedConfig.configured && typeof console !== 'undefined') {
  console.warn(
    `[E-INSTITUTE Auth Config] ${resolvedConfig.issueCode}: ${resolvedConfig.diagnostic}.`,
    supabaseConfigDiagnostics
  );
}

const unconfiguredFetch: typeof fetch = async () => {
  throw new Error(
    resolvedConfig.diagnostic
      ? `Authentication service is not configured (${resolvedConfig.diagnostic}).`
      : 'Authentication service is not configured.'
  );
};

const DEFAULT_API_TIMEOUT_MS = 25_000;
const STORAGE_API_TIMEOUT_MS = 60_000;

const fetchWithTimeout: typeof fetch = async (input, init) => {
  if (typeof AbortController === 'undefined') {
    return fetch(input, init);
  }
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const timeoutMs = urlStr.includes('/storage/v1/') ? STORAGE_API_TIMEOUT_MS : DEFAULT_API_TIMEOUT_MS;
  const controller = new AbortController();
  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
};

const clientEndpoint = resolvedConfig.configured ? resolvedConfig.url : 'https://unconfigured.invalid';
const clientKey = resolvedConfig.configured ? resolvedConfig.anonKey : 'unconfigured-public-client-key';
const globalFetchConfig = resolvedConfig.configured ? { fetch: fetchWithTimeout } : { fetch: unconfiguredFetch };

const ephemeralMemoryStorage = {
  getItem: (_key: string) => null,
  setItem: (_key: string, _value: string) => {},
  removeItem: (_key: string) => {},
};

/**
 * Isolated non-persisted Auth client used only for provisioning fallback signUp() calls
 * so the active HOD/Admin browser session and AuthContext are never swapped or logged out.
 */
export const createEphemeralAuthClient = () =>
  createClient(clientEndpoint, clientKey, {
    global: globalFetchConfig,
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'ei_ephemeral_auth_client',
      storage: ephemeralMemoryStorage,
    },
  });

export const supabase = createClient(clientEndpoint, clientKey, {
  global: globalFetchConfig,
  auth: {
    flowType: 'pkce',
    autoRefreshToken: resolvedConfig.configured,
    persistSession: resolvedConfig.configured,
    detectSessionInUrl: resolvedConfig.configured,
  },
});
