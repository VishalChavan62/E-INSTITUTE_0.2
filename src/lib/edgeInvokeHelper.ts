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
