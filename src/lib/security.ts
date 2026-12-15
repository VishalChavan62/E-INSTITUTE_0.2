// src/lib/security.ts
import type { Session } from '@supabase/supabase-js';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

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

export interface PasswordCheckItem {
  key: string;
  label: string;
  passed: boolean;
}

export interface PasswordStrengthResult {
  valid: boolean;
  error?: string;
  score: number;
  maxScore: number;
  label: 'Weak' | 'Fair' | 'Good' | 'Strong';
  checks: PasswordCheckItem[];
}

export const getPasswordPolicyChecks = (
  password: string,
  contextEmail?: string
): PasswordCheckItem[] => {
  const emailLocal = contextEmail?.split('@')[0]?.trim().toLowerCase() ?? '';
  const hasMinLen = password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH;
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSpecial = /[^A-Za-z0-9\s]/.test(password);
  const noEdgeSpaceOrCtrl =
    password === password.trim() && !/[\x00-\x1F\x7F]/.test(password);
  const notCommon =
    !COMMON_WEAK_PASSWORDS.has(password.toLowerCase()) &&
    (emailLocal.length < 3 || !password.toLowerCase().includes(emailLocal));

  return [
    { key: 'length', label: `At least ${PASSWORD_MIN_LENGTH} characters`, passed: hasMinLen },
    { key: 'upper', label: 'One uppercase letter (A-Z)', passed: hasUpper },
    { key: 'lower', label: 'One lowercase letter (a-z)', passed: hasLower },
    { key: 'digit', label: 'One numeric digit (0-9)', passed: hasDigit },
    { key: 'special', label: 'One special symbol (!@#$...)', passed: hasSpecial },
    {
      key: 'hygiene',
      label: 'Not common, no leading/trailing spaces',
      passed: noEdgeSpaceOrCtrl && notCommon && password.length > 0,
    },
  ];
};

export const validateStrongPassword = (
  password: string,
  contextEmail?: string
): PasswordStrengthResult => {
  const checks = getPasswordPolicyChecks(password, contextEmail);
  const score = checks.filter((c) => c.passed).length;
  const maxScore = checks.length;
  const allPassed = score === maxScore;

  let label: PasswordStrengthResult['label'] = 'Weak';
  if (score >= 6) label = 'Strong';
  else if (score >= 4) label = 'Good';
  else if (score >= 3) label = 'Fair';

  let error: string | undefined;
  if (!password) {
    error = 'Password is required.';
  } else if (password.length > PASSWORD_MAX_LENGTH) {
    error = `Password must not exceed ${PASSWORD_MAX_LENGTH} characters.`;
  } else if (password !== password.trim() || /[\x00-\x1F\x7F]/.test(password)) {
    error = 'Password cannot begin/end with spaces or contain control characters.';
  } else if (!allPassed) {
    const failed = checks.find((c) => !c.passed);
    error = failed
      ? `Weak password: ${failed.label.toLowerCase()} required.`
      : 'Please choose a stronger password.';
  }

  return { valid: allPassed, error, score, maxScore, label, checks };
};

export const validateLoginPassword = (
  password: string
): { valid: boolean; error?: string } => {
  if (!password) {
    return { valid: false, error: 'Please enter your password.' };
  }
  if (password.length < 6) {
    return { valid: false, error: 'Password must contain at least 6 characters.' };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return { valid: false, error: `Password exceeds maximum length (${PASSWORD_MAX_LENGTH}).` };
  }
  if (/[\x00-\x1F\x7F]/.test(password)) {
    return { valid: false, error: 'Password contains invalid control characters.' };
  }
  return { valid: true };
};

const TEMP_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const TEMP_LOWER = 'abcdefghjkmnpqrstuvwxyz';
const TEMP_DIGIT = '23456789';
const TEMP_SYMBOL = '!@#$%&*?+-';
const TEMP_ALL = `${TEMP_UPPER}${TEMP_LOWER}${TEMP_DIGIT}${TEMP_SYMBOL}`;

function pickSecureIndex(maxExclusive: number): number {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    while (true) {
      cryptoObj.getRandomValues(buf);
      if (buf[0] < limit) return buf[0] % maxExclusive;
    }
  }
  throw new Error('Cryptographically secure random generator is unavailable.');
}

function pickSecureChar(charset: string): string {
  return charset.charAt(pickSecureIndex(charset.length));
}

/**
 * Generates a cryptographically random temporary password compliant with E-INSTITUTE's
 * strong password policy while avoiding ambiguous characters and the user email prefix.
 */
export const generateSecureTemporaryPassword = (
  contextEmail?: string,
  length = 12
): string => {
  const safeLen = Math.max(8, Math.min(32, Math.floor(length)));
  for (let attempt = 0; attempt < 25; attempt++) {
    const chars: string[] = [
      pickSecureChar(TEMP_UPPER),
      pickSecureChar(TEMP_UPPER),
      pickSecureChar(TEMP_LOWER),
      pickSecureChar(TEMP_LOWER),
      pickSecureChar(TEMP_DIGIT),
      pickSecureChar(TEMP_DIGIT),
      pickSecureChar(TEMP_SYMBOL),
      pickSecureChar(TEMP_SYMBOL),
    ];
    while (chars.length < safeLen) {
      chars.push(pickSecureChar(TEMP_ALL));
    }
    for (let i = chars.length - 1; i > 0; i--) {
      const j = pickSecureIndex(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const candidate = chars.join('');
    if (validateStrongPassword(candidate, contextEmail).valid) {
      return candidate;
    }
  }
  throw new Error('Unable to generate compliant temporary password.');
};

/* ─── Input, File & URL Validation ─────────────────────────────────────── */

const STRICT_EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

export const validateEmail = (
  raw: string
): { valid: boolean; value: string; error?: string } => {
  const value = raw.trim().toLowerCase();
  if (!value) {
    return { valid: false, value, error: 'Institutional email address is required.' };
  }
  if (value.length > 254 || value.includes('..') || !STRICT_EMAIL_REGEX.test(value)) {
    return {
      valid: false,
      value,
      error: 'Please enter a valid email address (e.g., user@institute.edu).',
    };
  }
  return { valid: true, value };
};

export const validateMobile = (
  raw: string,
  required = false
): { valid: boolean; value: string; error?: string } => {
  const cleaned = raw.trim().replace(/[\s()-]/g, '');
  if (!cleaned) {
    if (required) {
      return { valid: false, value: '', error: 'Mobile number is required.' };
    }
    return { valid: true, value: '' };
  }
  if (!/^\+?[0-9]{10,15}$/.test(cleaned)) {
    return {
      valid: false,
      value: cleaned,
      error: 'Mobile number must be 10 to 15 digits (optional leading +).',
    };
  }
  return { valid: true, value: cleaned };
};

export const sanitizeText = (raw: string, maxLength = 2000): string => {
  return raw
    .replace(/\u00A0/g, ' ')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim()
    .slice(0, maxLength);
};

export const formatPostgrestFilterValue = (raw: string): string => {
  const safe = raw
    .replace(/[\x00-\x1F\x7F,"'()\\]/g, '')
    .trim()
    .toLowerCase();
  return `"${safe}"`;
};

export const validatePersonName = (
  raw: string,
  fieldLabel = 'Name'
): { valid: boolean; value: string; error?: string } => {
  const cleaned = sanitizeText(raw, 100);
  if (cleaned.length < 2) {
    return { valid: false, value: cleaned, error: `${fieldLabel} must be at least 2 characters.` };
  }
  if (/[<>]/.test(cleaned)) {
    return { valid: false, value: cleaned, error: `${fieldLabel} contains disallowed characters.` };
  }
  return { valid: true, value: cleaned };
};

export const isValidUuid = (value: string | undefined): boolean => {
  if (!value) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value.trim()
  );
};

export const escapeHtml = (input: string): string =>
  input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Strips executable HTML vectors (<script>, <iframe>, <object>, <embed>,
 * <base>, <meta http-equiv="refresh">, inline on*= handlers, and
 * javascript:/vbscript:/data:text/html URIs) from uploaded report templates.
 */
const FORBIDDEN_TEMPLATE_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'base',
  'frame',
  'frameset',
  'noscript',
]);

const URI_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'data']);

export const sanitizeReportHtmlTemplate = (rawHtml: string): string => {
  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawHtml, 'text/html');

    doc
      .querySelectorAll('script,iframe,object,embed,applet,base,frame,frameset,meta[http-equiv]')
      .forEach((node) => {
        if (node.tagName.toLowerCase() === 'meta') {
          const equiv = (node.getAttribute('http-equiv') ?? '').trim().toLowerCase();
          if (equiv !== 'refresh') return;
        }
        node.remove();
      });

    const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_ELEMENT);
    const elements: Element[] = [];
    let current = walker.nextNode();
    while (current) {
      if (current instanceof Element) elements.push(current);
      current = walker.nextNode();
    }

    for (const el of elements) {
      if (FORBIDDEN_TEMPLATE_TAGS.has(el.tagName.toLowerCase())) {
        el.remove();
        continue;
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase().replace(/[\s\u0000-\u001f]+/g, '');
        if (name.startsWith('on') || name === 'srcdoc') {
          el.removeAttribute(attr.name);
        } else if (
          URI_ATTRS.has(name) &&
          (val.startsWith('javascript:') || val.startsWith('vbscript:') || val.startsWith('data:text/html'))
        ) {
          el.setAttribute(attr.name, '#');
        }
      }
    }

    const bodyHtml = doc.body?.innerHTML ?? '';
    const hasDocShell = /<\s*(?:!doctype|html|head)\b/i.test(rawHtml);
    if (!hasDocShell) return bodyHtml;
    const doctype = /^\s*<!doctype\b/i.test(rawHtml) ? '<!DOCTYPE html>\n' : '';
    return `${doctype}${doc.documentElement.outerHTML}`;
  }

  // Non-DOM fallback for CLI/Node verification scripts
  let sanitized = rawHtml;
  let prev = '';
  while (sanitized !== prev) {
    prev = sanitized;
    sanitized = sanitized
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
      .replace(/<script\b[^>]*\/?>/gi, '')
      .replace(/<(iframe|object|embed|applet|base)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<(iframe|object|embed|applet|base|frame|frameset)\b[^>]*\/?>/gi, '')
      .replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*>/gi, '')
      .replace(/\s+(?:on[a-z]+|srcdoc)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(href|src|action|formaction|xlink:href)\s*=\s*(['"])\s*(?:javascript|vbscript|data\s*:\s*text\/html):[^'"]*\2/gi, '$1=$2#$2')
      .replace(/(href|src|action|formaction|xlink:href)\s*=\s*(?:javascript|vbscript|data\s*:\s*text\/html):[^\s>]+/gi, '$1="#"');
  }
  return sanitized;
};

export const sanitizeSpreadsheetCell = (value: unknown): unknown => {
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
};

const DANGEROUS_EXTENSIONS = new Set([
  'exe',
  'bat',
  'cmd',
  'sh',
  'ps1',
  'msi',
  'dll',
  'js',
  'mjs',
  'cjs',
  'ts',
  'html',
  'htm',
  'svg',
  'php',
  'py',
  'rb',
  'pl',
  'vbs',
  'scr',
  'jar',
  'com',
]);

export const DEFAULT_ALLOWED_UPLOAD_EXTENSIONS = [
  'pdf',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'csv',
  'txt',
  'png',
  'jpg',
  'jpeg',
  'webp',
] as const;

export const ALLOWED_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'] as const;
export const ALLOWED_SPREADSHEET_EXTENSIONS = ['xlsx', 'xls', 'csv'] as const;

export const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_SPREADSHEET_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export const validateUploadFile = (
  file: File,
  options?: {
    allowedExtensions?: readonly string[];
    maxSizeBytes?: number;
  }
): { valid: boolean; error?: string } => {
  const allowed = options?.allowedExtensions ?? DEFAULT_ALLOWED_UPLOAD_EXTENSIONS;
  const maxBytes = options?.maxSizeBytes ?? MAX_UPLOAD_SIZE_BYTES;

  if (!file || !file.name) {
    return { valid: false, error: 'No file selected.' };
  }
  if (file.name.includes('..') || file.name.includes('/') || file.name.includes('\\')) {
    return { valid: false, error: 'Invalid filename: path traversal characters are blocked.' };
  }
  if (file.size === 0) {
    return { valid: false, error: 'Uploaded file cannot be empty.' };
  }
  if (file.size > maxBytes) {
    const maxMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
    return { valid: false, error: `File exceeds maximum allowed size of ${maxMb} MB.` };
  }

  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!ext || DANGEROUS_EXTENSIONS.has(ext) || !allowed.includes(ext)) {
    return {
      valid: false,
      error: `Unsupported or unsafe file type (.${ext || 'unknown'}). Allowed: ${allowed.join(', ')}.`,
    };
  }

  return { valid: true };
};

/**
 * Validates internal SPA return paths so backslashes, control characters (`\t`, `\r`, `\n`),
 * or protocol-relative `//host` URLs can never trigger an open redirect.
 */
export const sanitizeInternalReturnPath = (rawPath: unknown): string | null => {
  if (typeof rawPath !== 'string') return null;
  const candidate = rawPath.trim();
  if (!candidate || candidate.length > 512) return null;
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.startsWith('/\\')) {
    return null;
  }
  if (/[\x00-\x1F\x7F\\]/.test(candidate)) {
    return null;
  }
  return candidate;
};

export const isSafeStorageOrHttpUrl = (pathOrUrl: string): boolean => {
  const trimmed = pathOrUrl.trim();
  if (!trimmed || /[\x00-\x1F\x7F]/.test(trimmed)) return false;

  if (/^(https?:)?\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.username || parsed.password) return false;
      if (parsed.protocol === 'https:') return true;
      if (
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      ) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    // Reject javascript:, data:, vbscript:, file:, etc.
    return false;
  }

  if (trimmed.startsWith('/') || trimmed.includes('..') || trimmed.includes('\\')) {
    return false;
  }

  return /^[a-z0-9-_]+\/[a-zA-Z0-9._-]+$/.test(trimmed);
};

/* ─── Token & Session Security Helpers ─────────────────────────────────── */

export const isSessionTokenValid = (session: Session | null): boolean => {
  if (!session?.access_token) return false;
  const parts = session.access_token.split('.');
  if (parts.length !== 3) return false;
  if (typeof session.expires_at === 'number') {
    const nowSec = Math.floor(Date.now() / 1000);
    if (session.expires_at <= nowSec) return false;
  }
  return true;
};

export const clearTransientAuthStorage = (): void => {
  try {
    // Clear volatile session storage keys while retaining persistent brute-force rate limits.
    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && (k.startsWith('ei_auth_') || k.startsWith('ei_nonce_'))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // Storage access denied; fail safely.
  }
};

export const generateSecureToken = (byteLength = 16): string => {
  const bytes = new Uint8Array(byteLength);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/* ─── Persistent Anti-Bot Rate Limiting & Interactive Challenge ────────── */

const RL_STORAGE_PREFIX = 'ei_sec_rl_v2_';
const RL_SALT = 'EINSTITUTE_RL_GUARD_2026';
const RL_IDLE_RESET_MS = 15 * 60 * 1000;
const RL_ACCOUNT_THRESHOLD = 5;
const RL_GLOBAL_THRESHOLD = 15;

const fnv1aHash = (str: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(16);
};

interface RateLimitRecord {
  fails: number;
  lockUntil: number;
  lastAttemptAt: number;
  strikes: number;
  sig: string;
}

const getRlBucketKey = (identifier?: string): string => {
  const normalized = (identifier ?? 'global').trim().toLowerCase() || 'global';
  return `${RL_STORAGE_PREFIX}${fnv1aHash(normalized)}`;
};

const signRecord = (fails: number, lockUntil: number, lastAttemptAt: number, strikes: number): string =>
  fnv1aHash(`${RL_SALT}:v2:${fails}:${lockUntil}:${lastAttemptAt}:${strikes}`);

const emptyRecord = (): Omit<RateLimitRecord, 'sig'> => ({
  fails: 0,
  lockUntil: 0,
  lastAttemptAt: 0,
  strikes: 0,
});

const readRateLimitRecord = (key: string): Omit<RateLimitRecord, 'sig'> => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return emptyRecord();
    const parsed = JSON.parse(raw) as Partial<RateLimitRecord>;
    const fails = Number(parsed.fails ?? 0);
    const lockUntil = Number(parsed.lockUntil ?? 0);
    const lastAttemptAt = Number(parsed.lastAttemptAt ?? 0);
    const strikes = Number(parsed.strikes ?? 0);
    const expectedSig = signRecord(fails, lockUntil, lastAttemptAt, strikes);
    if (
      !Number.isFinite(fails) ||
      !Number.isFinite(lockUntil) ||
      !Number.isFinite(lastAttemptAt) ||
      !Number.isFinite(strikes) ||
      parsed.sig !== expectedSig
    ) {
      // Tampered payload -> enforce brief cooldown rather than resetting security state.
      const now = Date.now();
      return { fails: RL_ACCOUNT_THRESHOLD, lockUntil: now + 60 * 1000, lastAttemptAt: now, strikes: 1 };
    }

    const now = Date.now();
    // If cooldown already expired and user has been idle for 15m, expire stale strikes.
    if ((lockUntil === 0 || now >= lockUntil) && lastAttemptAt > 0 && now - lastAttemptAt > RL_IDLE_RESET_MS) {
      localStorage.removeItem(key);
      return emptyRecord();
    }

    // If cooldown was served cleanly, clear old lockUntil & reset attempt count for next cycle.
    if (lockUntil > 0 && now >= lockUntil) {
      return { fails: 0, lockUntil: 0, lastAttemptAt, strikes };
    }

    return { fails, lockUntil, lastAttemptAt, strikes };
  } catch {
    return emptyRecord();
  }
};

const writeRateLimitRecord = (
  key: string,
  fails: number,
  lockUntil: number,
  lastAttemptAt: number,
  strikes: number
): void => {
  try {
    const payload: RateLimitRecord = {
      fails,
      lockUntil,
      lastAttemptAt,
      strikes,
      sig: signRecord(fails, lockUntil, lastAttemptAt, strikes),
    };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // Ignore quota errors
  }
};

export const getLockoutStatus = (
  identifier?: string
): { fails: number; remainingSeconds: number; scope: 'none' | 'account' | 'global' } => {
  const globalRec = readRateLimitRecord(getRlBucketKey('global'));
  const accountRec = identifier?.trim() ? readRateLimitRecord(getRlBucketKey(identifier)) : emptyRecord();
  const now = Date.now();

  const globalDiff = Math.ceil((globalRec.lockUntil - now) / 1000);
  const accountDiff = Math.ceil((accountRec.lockUntil - now) / 1000);

  if (globalDiff > 0 && globalDiff >= accountDiff) {
    return {
      fails: Math.max(globalRec.fails, accountRec.fails),
      remainingSeconds: globalDiff,
      scope: 'global',
    };
  }

  if (accountDiff > 0) {
    return {
      fails: accountRec.fails,
      remainingSeconds: accountDiff,
      scope: 'account',
    };
  }

  return {
    fails: accountRec.fails,
    remainingSeconds: 0,
    scope: 'none',
  };
};

export const recordAuthFailure = (
  identifier?: string
): { fails: number; lockoutSeconds: number; attemptsRemaining: number } => {
  const now = Date.now();
  const normalizedId = identifier?.trim().toLowerCase();

  // 1. Update global credential-stuffing guard (high threshold so testing/switching accounts is unaffected)
  const globalKey = getRlBucketKey('global');
  const prevGlobal = readRateLimitRecord(globalKey);
  const nextGlobalFails = prevGlobal.fails + 1;
  let globalLockSec = 0;
  let nextGlobalStrikes = prevGlobal.strikes;
  let savedGlobalFails = nextGlobalFails;

  if (nextGlobalFails >= RL_GLOBAL_THRESHOLD) {
    nextGlobalStrikes += 1;
    globalLockSec = Math.min(180, 60 * nextGlobalStrikes);
    savedGlobalFails = 0;
  }
  const globalLockUntil = globalLockSec > 0 ? now + globalLockSec * 1000 : prevGlobal.lockUntil;
  writeRateLimitRecord(globalKey, savedGlobalFails, globalLockUntil, now, nextGlobalStrikes);

  // 2. Update per-account threshold (5 failed credentials -> 60s, then 120s, capped at 180s)
  if (!normalizedId) {
    return {
      fails: nextGlobalFails,
      lockoutSeconds: globalLockSec,
      attemptsRemaining: Math.max(0, RL_GLOBAL_THRESHOLD - nextGlobalFails),
    };
  }

  const accKey = getRlBucketKey(normalizedId);
  const prevAcc = readRateLimitRecord(accKey);
  const nextAccFails = prevAcc.fails + 1;
  let accLockSec = 0;
  let nextAccStrikes = prevAcc.strikes;
  let savedAccFails = nextAccFails;

  if (nextAccFails >= RL_ACCOUNT_THRESHOLD) {
    nextAccStrikes += 1;
    accLockSec = nextAccStrikes === 1 ? 60 : nextAccStrikes === 2 ? 120 : 180;
    savedAccFails = 0;
  }

  const accLockUntil = accLockSec > 0 ? now + accLockSec * 1000 : prevAcc.lockUntil;
  writeRateLimitRecord(accKey, savedAccFails, accLockUntil, now, nextAccStrikes);

  const peakLockSec = Math.max(globalLockSec, accLockSec);
  return {
    fails: nextAccFails,
    lockoutSeconds: peakLockSec,
    attemptsRemaining: peakLockSec > 0 ? 0 : Math.max(0, RL_ACCOUNT_THRESHOLD - nextAccFails),
  };
};

export const clearAuthFailures = (identifier?: string): void => {
  try {
    localStorage.removeItem(getRlBucketKey('global'));
    if (identifier?.trim()) localStorage.removeItem(getRlBucketKey(identifier));
    // Also purge any stale v1 lockout entries upon verified sign-in
    const staleKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('ei_sec_rl_v1_')) staleKeys.push(k);
    }
    staleKeys.forEach((k) => localStorage.removeItem(k));
    sessionStorage.removeItem('ei_auth_fails');
    sessionStorage.removeItem('ei_auth_lock_until');
  } catch {
    // Fail safely
  }
};

export interface BotChallenge {
  id: string;
  question: string;
  expectedHash: string;
  expiresAt: number;
}

const randomInt = (min: number, max: number): number => {
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return min + (arr[0] % (max - min + 1));
  }
  return min + Math.floor(Math.random() * (max - min + 1));
};

export const createBotChallenge = (): BotChallenge => {
  const id = generateSecureToken(8);
  const ops = ['+', '-'] as const;
  const op = ops[randomInt(0, ops.length - 1)];
  let a = randomInt(3, 19);
  let b = randomInt(2, 12);
  if (op === '-' && b >= a) {
    const tmp = a + b;
    a = tmp;
  }
  const answer = op === '+' ? a + b : a - b;
  return {
    id,
    question: `${a} ${op} ${b}`,
    expectedHash: fnv1aHash(`${RL_SALT}:BOT:${id}:${answer}`),
    expiresAt: Date.now() + 5 * 60 * 1000, // 5 minute challenge expiry
  };
};

export const verifyBotChallenge = (
  challenge: BotChallenge,
  userAnswer: string
): boolean => {
  if (!challenge || Date.now() > challenge.expiresAt) return false;
  const cleaned = userAnswer.trim();
  if (!/^-?[0-9]+$/.test(cleaned)) return false;
  const actualHash = fnv1aHash(`${RL_SALT}:BOT:${challenge.id}:${cleaned}`);
  return actualHash === challenge.expectedHash;
};

/* ─── Security Error Sanitizer ─────────────────────────────────────────── */

export const sanitizeErrorMessage = (
  err: unknown,
  fallback = 'An unexpected error occurred. Please try again.'
): string => {
  if (!err) return fallback;

  const rawMsg =
    typeof err === 'string'
      ? err
      : typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : '';

  const lower = rawMsg.toLowerCase();
  if (!lower.trim()) return fallback;

  if (
    lower.includes('invalid login credentials') ||
    lower.includes('invalid_credentials') ||
    lower.includes('invalid grant')
  ) {
    return 'Invalid email or password.';
  }

  if (lower.includes('email not confirmed')) {
    return 'Email verification is pending for this account. Please verify your email or contact your administrator.';
  }

  if (lower.includes('user already registered') || lower.includes('already been registered')) {
    return 'This account cannot be created with the provided email. Please check existing records.';
  }

  if (
    lower.includes('too many requests') ||
    lower.includes('rate limit') ||
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('over_request_rate_limit') ||
    lower.includes('429')
  ) {
    return 'Authentication rate limit reached from multiple requests. Wait a minute and retry, or contact Admin to enable server-side provisioning.';
  }

  if (
    lower.includes('jwt expired') ||
    lower.includes('invalid jwt') ||
    lower.includes('refresh_token') ||
    lower.includes('session_not_found') ||
    lower.includes('not authenticated')
  ) {
    return 'Your authentication session has expired or is invalid. Please sign in again.';
  }

  if (
    lower.includes('different from the old password') ||
    lower.includes('same_password') ||
    lower.includes('reuse previous password')
  ) {
    return 'Your new personal password must be different from your temporary password.';
  }

  if (lower.includes('captcha') || lower.includes('turnstile')) {
    return 'Human verification check failed. Please complete the verification and retry.';
  }

  if (lower.includes('row-level security') || lower.includes('42501') || lower.includes('permission denied')) {
    return 'Access denied: you do not have permission to perform this action.';
  }

  if (lower.includes('duplicate key') || lower.includes('23505')) {
    return 'A duplicate record already exists.';
  }

  if (lower.includes('foreign key') || lower.includes('23503')) {
    return 'This record cannot be modified or deleted while linked to existing academic data.';
  }

  if (lower.includes('invalid input syntax') || lower.includes('22p02')) {
    return 'Invalid input identifier or format.';
  }

  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('abort') ||
    lower.includes('etimedout')
  ) {
    return 'Request timed out. Refresh the list to verify whether the record was created before retrying.';
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('fetcherror')
  ) {
    return 'Unable to reach the server. Please check your network connection and retry.';
  }

  if (
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable') ||
    lower.includes('internal server error')
  ) {
    return 'Server is temporarily unavailable. Please wait a moment and try again.';
  }

  // Strip potentially sensitive PostgreSQL schema/table/constraint internals from fallback messages
  if (
    /relation\s+"[^"]+"/i.test(rawMsg) ||
    /constraint\s+"[^"]+"/i.test(rawMsg) ||
    /table\s+"[^"]+"/i.test(rawMsg) ||
    /column\s+"[^"]+"/i.test(rawMsg) ||
    /Key\s+\([^)]+\)=/i.test(rawMsg) ||
    /\bpg_[a-z0-9_]+/i.test(rawMsg) ||
    /\bSQLSTATE\b/i.test(rawMsg)
  ) {
    return fallback;
  }

  // Truncate excessive length messages
  return rawMsg.length > 220 ? `${rawMsg.slice(0, 217)}...` : rawMsg;
};

export type ProvisioningErrorCategory =
  | 'duplicate'
  | 'constraint'
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'unauthorized'
  | 'server'
  | 'validation'
  | 'unknown';

export interface ProvisioningErrorInfo {
  category: ProvisioningErrorCategory;
  message: string;
}

/**
 * Classifies staff/user provisioning failures cleanly across duplicate entities,
 * database constraint conflicts, Supabase rate limits, timeouts, network errors,
 * authorization rejections, and temporary server errors.
 */
export const classifyProvisioningError = (
  err: unknown,
  options: { entityLabel?: string; email?: string; status?: number; fallback?: string } = {}
): ProvisioningErrorInfo => {
  const label = options.entityLabel ?? 'Lab Assistant';
  const fallback = options.fallback ?? `Unable to create ${label} account.`;
  const errObj = (typeof err === 'object' && err !== null ? err : {}) as {
    message?: unknown;
    code?: unknown;
    status?: unknown;
    name?: unknown;
  };
  const rawMsg =
    typeof err === 'string'
      ? err
      : String(errObj.message ?? '');
  const code = String(errObj.code ?? '').toUpperCase();
  const status = options.status ?? (typeof errObj.status === 'number' ? errObj.status : undefined);
  const name = String(errObj.name ?? '');
  const lower = rawMsg.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    code === '42501' ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('access denied') ||
    lower.includes('permission denied') ||
    lower.includes('row-level security') ||
    lower.includes('only active hods') ||
    lower.includes('only active administrators')
  ) {
    return {
      category: 'unauthorized',
      message: rawMsg.includes('Access denied') || rawMsg.includes('Forbidden')
        ? rawMsg
        : 'Unauthorized: you do not have permission to add this account or department assignment.',
    };
  }

  if (
    status === 429 ||
    lower.includes('too many requests') ||
    lower.includes('rate limit') ||
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('over_request_rate_limit') ||
    lower.includes('can only request this after')
  ) {
    return {
      category: 'rate_limit',
      message:
        'Supabase signup rate limit was reached. Wait a moment before retrying, or deploy the `hod-staff-manager` Edge Function for unlimited server-side staff creation.',
    };
  }

  if (
    status === 409 && !lower.includes('constraint') ||
    code === '23505' ||
    lower.includes('already exists') ||
    lower.includes('already been registered') ||
    lower.includes('user already registered') ||
    lower.includes('duplicate key')
  ) {
    const emailPart = options.email ? ` with email "${options.email}"` : '';
    return {
      category: 'duplicate',
      message: `Duplicate ${label}: an account or record${emailPart} already exists.`,
    };
  }

  if (
    code === '23503' ||
    code === '23514' ||
    code === '23502' ||
    status === 409 ||
    lower.includes('foreign key') ||
    lower.includes('constraint') ||
    lower.includes('violates check')
  ) {
    return {
      category: 'constraint',
      message: `Database constraint conflict while saving ${label}. Verify the selected department, branch, and unique fields.`,
    };
  }

  if (
    name === 'AbortError' ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    status === 408 ||
    status === 504
  ) {
    return {
      category: 'timeout',
      message: `Request timed out while creating ${label}. Refresh the roster to check if the account was saved before retrying.`,
    };
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('fetcherror') ||
    lower.includes('offline')
  ) {
    return {
      category: 'network',
      message: 'Network connection error. Check your internet connection and retry.',
    };
  }

  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    lower.includes('service unavailable') ||
    lower.includes('bad gateway') ||
    lower.includes('internal server error')
  ) {
    return {
      category: 'server',
      message: 'Temporary server failure while creating the account. Wait a moment and retry.',
    };
  }

  if (status === 400 || lower.includes('password') || lower.includes('invalid email')) {
    return {
      category: 'validation',
      message: sanitizeErrorMessage(err, fallback),
    };
  }

  return {
    category: 'unknown',
    message: sanitizeErrorMessage(err, fallback),
  };
};
