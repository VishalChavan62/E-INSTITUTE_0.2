import { sanitizeErrorMessage } from './security';

export interface EdgeInvokeFailureAnalysis {
  fallbackAllowed: boolean;
  errorMessage: string;
  status?: number;
}

/**
 * Inspects a Supabase `functions.invoke()` result/error pair so callers can cleanly
 * distinguish an undeployed/unreachable Edge Function (404 / NOT_FOUND / fetch / relay
 * -> allow controlled fallback) from an authoritative server rejection (400 / 401 / 403 / 409 / 500
 * -> extract the JSON error payload and abort without fallback).
 */
export async function inspectEdgeInvokeFailure(
  fnData: unknown,
  fnErr: unknown,
  fallbackError = 'Unable to complete administrative request.'
): Promise<EdgeInvokeFailureAnalysis> {
  const errObj = fnErr as {
    name?: string;
    message?: string;
    status?: number;
    context?: unknown;
  } | null;

  const dataErr = (fnData as { error?: string } | null)?.error;
  const rawMsg = String(errObj?.message ?? '').toLowerCase();
  const errName = String(errObj?.name ?? '');

  let status: number | undefined = typeof errObj?.status === 'number' ? errObj.status : undefined;
  let bodyJson: { error?: string; message?: string; code?: string } | null = null;

  const ctx = errObj?.context as
    | {
        status?: number;
        clone?: () => { json: () => Promise<unknown> };
        json?: () => Promise<unknown>;
      }
    | undefined;

  if (ctx && typeof ctx.status === 'number') {
    status = ctx.status;
  }
  try {
    if (ctx && typeof ctx.clone === 'function') {
      bodyJson = (await ctx.clone().json()) as {
        error?: string;
        message?: string;
        code?: string;
      };
    } else if (ctx && typeof ctx.json === 'function') {
      bodyJson = (await ctx.json()) as {
        error?: string;
        message?: string;
        code?: string;
      };
    }
  } catch {
    bodyJson = null;
  }

  const bodyCode = String(bodyJson?.code ?? '').toUpperCase();
  const serverMessage =
    typeof dataErr === 'string' && dataErr.trim()
      ? dataErr.trim()
      : typeof bodyJson?.error === 'string' && bodyJson.error.trim()
        ? bodyJson.error.trim()
        : typeof bodyJson?.message === 'string' && bodyJson.message.trim()
          ? bodyJson.message.trim()
          : '';

  const isUnavailable =
    !dataErr &&
    (errName === 'FunctionsFetchError' ||
      errName === 'FunctionsRelayError' ||
      status === 404 ||
      bodyCode === 'NOT_FOUND' ||
      rawMsg.includes('failed to send') ||
      rawMsg.includes('relay') ||
      rawMsg.includes('404') ||
      rawMsg.includes('not found'));

  if (isUnavailable) {
    return { fallbackAllowed: true, errorMessage: '', status };
  }

  return {
    fallbackAllowed: false,
    errorMessage: serverMessage || sanitizeErrorMessage(fnErr, fallbackError),
    status,
  };
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

interface CircuitEntry {
  state: CircuitState;
  failures: number;
  openedAt: number;
  halfOpenInFlight: boolean;
}

const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_RECOVERY_TIMEOUT_MS = 30_000;
const circuitRegistry = new Map<string, CircuitEntry>();

function getOrCreateCircuit(key: string): CircuitEntry {
  let entry = circuitRegistry.get(key);
  if (!entry) {
    entry = { state: 'CLOSED', failures: 0, openedAt: 0, halfOpenInFlight: false };
    circuitRegistry.set(key, entry);
  }
  return entry;
}

export function getCircuitBreakerState(
  key = 'default',
  recoveryTimeoutMs = DEFAULT_RECOVERY_TIMEOUT_MS
): CircuitState {
  const entry = getOrCreateCircuit(key);
  if (entry.state === 'OPEN' && Date.now() - entry.openedAt >= recoveryTimeoutMs) {
    entry.state = 'HALF_OPEN';
    entry.halfOpenInFlight = false;
  }
  return entry.state;
}

export function resetCircuitBreaker(key?: string): void {
  if (key) {
    circuitRegistry.delete(key);
    return;
  }
  circuitRegistry.clear();
}

function recordCircuitSuccess(key: string): void {
  const entry = getOrCreateCircuit(key);
  entry.state = 'CLOSED';
  entry.failures = 0;
  entry.openedAt = 0;
  entry.halfOpenInFlight = false;
}

function recordCircuitFailure(
  key: string,
  failureThreshold = DEFAULT_FAILURE_THRESHOLD
): void {
  const entry = getOrCreateCircuit(key);
  if (entry.state === 'HALF_OPEN') {
    entry.state = 'OPEN';
    entry.openedAt = Date.now();
    entry.halfOpenInFlight = false;
    return;
  }
  entry.failures += 1;
  if (entry.failures >= Math.max(1, failureThreshold)) {
    entry.state = 'OPEN';
    entry.openedAt = Date.now();
    entry.halfOpenInFlight = false;
  }
}

function parseRetryAfterMs(err: unknown): number | null {
  const ctx = (err as { context?: { headers?: { get?: (name: string) => string | null } } } | null)?.context;
  const headerVal = ctx?.headers?.get?.('retry-after');
  if (!headerVal) return null;
  const sec = Number(headerVal);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(5_000, Math.max(250, Math.ceil(sec * 1000)));
  }
  return null;
}

export interface ResilientEdgeInvokeOptions {
  timeoutMs?: number;
  maxAttempts?: number;
  retryable?: boolean;
  /** Marks a write operation safe to retry on thrown network errors (defaults true only if idempotencyKey is set). */
  idempotent?: boolean;
  idempotencyKey?: string;
  /** Service identifier for the circuit breaker (e.g. 'student-auth-manager'). */
  circuitKey?: string;
  failureThreshold?: number;
  recoveryTimeoutMs?: number;
}

const sleepWithJitter = (baseMs: number) =>
  new Promise<void>((resolve) => {
    const jitter = Math.floor(Math.random() * 140);
    setTimeout(resolve, baseMs + jitter);
  });

/**
 * Invokes a Supabase Edge Function with a per-service circuit breaker (CLOSED/OPEN/HALF_OPEN),
 * AbortController timeout guard, Retry-After awareness, and bounded backoff strictly for
 * retryable reads or idempotency-keyed writes.
 */
export async function invokeEdgeWithResilience<T = unknown>(
  invokeFn: (signal?: AbortSignal, headers?: Record<string, string>) => Promise<{ data: T | null; error: unknown }>,
  options: ResilientEdgeInvokeOptions = {}
): Promise<{ data: T | null; error: unknown; timedOut: boolean; circuitOpen?: boolean }> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxAttempts = options.retryable ? Math.max(1, options.maxAttempts ?? 3) : 1;
  const canRetryThrownNetwork = Boolean(options.retryable && (options.idempotent || options.idempotencyKey));
  const circuitKey = options.circuitKey ?? 'default';
  const failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
  const recoveryTimeoutMs = options.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS;
  const headers: Record<string, string> | undefined = options.idempotencyKey
    ? { 'x-idempotency-key': options.idempotencyKey }
    : undefined;

  const circuitState = getCircuitBreakerState(circuitKey, recoveryTimeoutMs);
  const circuitEntry = getOrCreateCircuit(circuitKey);
  if (circuitState === 'OPEN' || (circuitState === 'HALF_OPEN' && circuitEntry.halfOpenInFlight)) {
    return {
      data: null,
      error: new Error('Service temporarily unavailable while recovering. Please retry shortly.'),
      timedOut: false,
      circuitOpen: true,
    };
  }
  if (circuitState === 'HALF_OPEN') {
    circuitEntry.halfOpenInFlight = true;
  }

  let lastData: T | null = null;
  let lastError: unknown = null;
  let timedOut = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let onAbort: (() => void) | null = null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await Promise.race([
        invokeFn(controller?.signal, headers),
        new Promise<{ data: null; error: Error }>((_, reject) => {
          if (!controller) return;
          onAbort = () => reject(new Error('Edge function request timed out.'));
          controller.signal.addEventListener('abort', onAbort, { once: true });
        }),
      ]);

      lastData = res.data;
      lastError = res.error;
      if (!res.error) {
        recordCircuitSuccess(circuitKey);
        return { data: res.data, error: null, timedOut: false };
      }

      const status =
        (res.error as { status?: number; context?: { status?: number } } | null)?.context?.status ??
        (res.error as { status?: number } | null)?.status;
      const isServerOutage = status === 502 || status === 503 || status === 504;
      const transient = status === 429 || isServerOutage;

      if (attempt < maxAttempts && transient) {
        const retryMs = parseRetryAfterMs(res.error) ?? (attempt === 1 ? 300 : 800);
        await sleepWithJitter(retryMs);
        continue;
      }

      if (isServerOutage) {
        recordCircuitFailure(circuitKey, failureThreshold);
      } else {
        // Authoritative 4xx / 429 / 404 responses confirm service reachability
        recordCircuitSuccess(circuitKey);
      }
      return { data: res.data, error: res.error, timedOut: false };
    } catch (err) {
      const isAbort = err instanceof Error && (err.name === 'AbortError' || err.message.includes('timed out'));
      timedOut = isAbort;
      lastError = err;
      if (attempt < maxAttempts && canRetryThrownNetwork && !isAbort) {
        await sleepWithJitter(attempt === 1 ? 300 : 800);
        continue;
      }
      recordCircuitFailure(circuitKey, failureThreshold);
      return { data: lastData, error: lastError, timedOut };
    } finally {
      if (timer) clearTimeout(timer);
      if (controller && onAbort) {
        controller.signal.removeEventListener('abort', onAbort);
      }
    }
  }
  return { data: lastData, error: lastError, timedOut };
}
