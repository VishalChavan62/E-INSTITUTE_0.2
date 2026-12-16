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

export interface ResilientEdgeInvokeOptions {
  timeoutMs?: number;
  maxAttempts?: number;
  retryable?: boolean;
  idempotencyKey?: string;
}

const sleepWithJitter = (baseMs: number) =>
  new Promise<void>((resolve) => {
    const jitter = Math.floor(Math.random() * 140);
    setTimeout(resolve, baseMs + jitter);
  });

/**
 * Invokes a Supabase Edge Function with an AbortController timeout guard and bounded
 * exponential backoff strictly for retryable reads or idempotency-keyed writes.
 */
export async function invokeEdgeWithResilience<T = unknown>(
  invokeFn: (signal?: AbortSignal, headers?: Record<string, string>) => Promise<{ data: T | null; error: unknown }>,
  options: ResilientEdgeInvokeOptions = {}
): Promise<{ data: T | null; error: unknown; timedOut: boolean }> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxAttempts = options.retryable ? Math.max(1, options.maxAttempts ?? 3) : 1;
  const headers: Record<string, string> | undefined = options.idempotencyKey
    ? { 'x-idempotency-key': options.idempotencyKey }
    : undefined;

  let lastData: T | null = null;
  let lastError: unknown = null;
  let timedOut = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await Promise.race([
        invokeFn(controller?.signal, headers),
        new Promise<{ data: null; error: Error }>((_, reject) => {
          if (!controller) return;
          controller.signal.addEventListener(
            'abort',
            () => reject(new Error('Edge function request timed out.')),
            { once: true }
          );
        }),
      ]);
      if (timer) clearTimeout(timer);

      lastData = res.data;
      lastError = res.error;
      if (!res.error) {
        return { data: res.data, error: null, timedOut: false };
      }

      const status = (res.error as { status?: number; context?: { status?: number } } | null)?.context?.status ??
        (res.error as { status?: number } | null)?.status;
      const transient = status === 429 || status === 502 || status === 503 || status === 504;
      if (attempt < maxAttempts && transient) {
        await sleepWithJitter(attempt === 1 ? 300 : 800);
        continue;
      }
      return { data: res.data, error: res.error, timedOut: false };
    } catch (err) {
      if (timer) clearTimeout(timer);
      const isAbort = err instanceof Error && (err.name === 'AbortError' || err.message.includes('timed out'));
      timedOut = isAbort;
      lastError = err;
      if (attempt < maxAttempts && options.retryable && !isAbort) {
        await sleepWithJitter(attempt === 1 ? 300 : 800);
        continue;
      }
      return { data: lastData, error: lastError, timedOut };
    }
  }
  return { data: lastData, error: lastError, timedOut };
}
