// Supabase Edge Function shared utility: optional Upstash Redis REST cache adapter
// Server-side Deno runtime ONLY. Never import into frontend `src/` bundles.
// Required Supabase Edge Secrets (when enabling distributed cache):
//   - UPSTASH_REDIS_REST_URL
//   - UPSTASH_REDIS_REST_TOKEN
//
// Security invariant: cache ONLY non-sensitive public/shared reference data under `ei:pub:*`.
// Never cache user-specific, role-specific, auth, attendance, or PII payloads across callers.

const PUBLIC_KEY_PREFIX = 'ei:pub:';
const DEFAULT_TIMEOUT_MS = 2_000;

function getRedisConfig(): { url: string; token: string } | null {
  try {
    const rawUrl = (Deno.env.get('UPSTASH_REDIS_REST_URL') ?? '').trim().replace(/\/+$/, '');
    const token = (Deno.env.get('UPSTASH_REDIS_REST_TOKEN') ?? '').trim();
    if (!rawUrl || !token || !rawUrl.startsWith('https://')) return null;
    return { url: rawUrl, token };
  } catch {
    return null;
  }
}

async function execRedisCommand(command: Array<string | number>, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
  const cfg = getRedisConfig();
  if (!cfg) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { result?: unknown };
    return json?.result ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildSafePublicKey(key: string): string | null {
  const cleaned = key.trim();
  if (!cleaned || cleaned.length > 160 || /[\s\x00-\x1F\x7F]/.test(cleaned)) return null;
  return cleaned.startsWith(PUBLIC_KEY_PREFIX) ? cleaned : `${PUBLIC_KEY_PREFIX}${cleaned}`;
}

export function isRedisCacheConfigured(): boolean {
  return getRedisConfig() !== null;
}

export async function getPublicCache<T>(key: string): Promise<T | null> {
  const fullKey = buildSafePublicKey(key);
  if (!fullKey) return null;
  const raw = await execRedisCommand(['GET', fullKey]);
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function setPublicCache(key: string, value: unknown, ttlSeconds = 300): Promise<boolean> {
  const fullKey = buildSafePublicKey(key);
  if (!fullKey) return false;
  const safeTtl = Math.max(5, Math.min(86_400, Math.floor(ttlSeconds)));
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
    if (serialized.length > 256_000) return false;
  } catch {
    return false;
  }
  const result = await execRedisCommand(['SET', fullKey, serialized, 'EX', safeTtl]);
  return result === 'OK';
}

export async function invalidatePublicCache(key: string): Promise<boolean> {
  const fullKey = buildSafePublicKey(key);
  if (!fullKey) return false;
  const result = await execRedisCommand(['DEL', fullKey]);
  return typeof result === 'number' && result >= 0;
}
