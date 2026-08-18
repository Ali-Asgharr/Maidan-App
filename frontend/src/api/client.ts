import type { FieldError } from '@/lib/types';

const TOKEN_KEY = 'maidan.token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

// Dispatched when a request fails because the *session itself* is invalid —
// AuthContext listens for this to clear session state and redirect to
// /login?reason=session_expired, since the backend re-validates status/flags
// on every request rather than trusting JWT claims (a revoked account hits
// this on its very next call).
export const SESSION_EXPIRED_EVENT = 'maidan:session-expired';

// middleware/auth.js's authenticateToken emits exactly these messages (401 or
// 403 depending on the case) when the token/session itself is the problem —
// as opposed to a 401/403 from business logic on an otherwise-valid session,
// e.g. change-password's "Current password is incorrect." (401) or
// authorizeRoles' "Access denied. Requires one of the following roles…"
// (403). There's no dedicated errorCode for this distinction server-side, so
// matching on the exact known strings is the only way to tell them apart;
// if that middleware's messages change, this list needs to change with it.
const SESSION_INVALID_MESSAGES = new Set([
  'Access denied. No authentication token provided.',
  'Invalid or expired authentication token.',
  'This account is no longer active. Please contact an administrator.',
]);

export class ApiError extends Error {
  status: number;
  errorCode?: string;
  fieldErrors?: FieldError[];
  retryAfterSeconds?: number;

  constructor(
    message: string,
    opts: { status: number; errorCode?: string; fieldErrors?: FieldError[]; retryAfterSeconds?: number }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.errorCode = opts.errorCode;
    this.fieldErrors = opts.fieldErrors;
    this.retryAfterSeconds = opts.retryAfterSeconds;
  }

  // Collapses express-validator's per-field errors into a lookup so a form
  // can attach the right message under the right input.
  fieldErrorMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const fe of this.fieldErrors ?? []) {
      if (!(fe.field in map)) map[fe.field] = fe.message;
    }
    return map;
  }
}

interface ApiEnvelope {
  success: boolean;
  message?: string;
  error?: string;
  errorCode?: string;
  errors?: FieldError[];
  data?: unknown;
}

function parseRetryAfterSeconds(res: Response): number | undefined {
  // express-rate-limit's draft-7 standardHeaders expose seconds-until-reset.
  const reset = res.headers.get('RateLimit-Reset') ?? res.headers.get('Retry-After');
  if (!reset) return undefined;
  const seconds = Number(reset);
  return Number.isFinite(seconds) ? seconds : undefined;
}

export async function apiRequest<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown; skipAuth?: boolean } = {}
): Promise<T> {
  const { method = 'GET', body, skipAuth = false } = options;
  const isFormData = body instanceof FormData;

  // Never set Content-Type ourselves for FormData — the browser has to add
  // the multipart boundary, which it only does if the header is left unset.
  const headers: Record<string, string> = {};
  if (!isFormData) headers['Content-Type'] = 'application/json';
  if (!skipAuth) {
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isFormData ? (body as FormData) : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Could not reach the server. Check your connection and try again.', { status: 0 });
  }

  let envelope: ApiEnvelope | undefined;
  try {
    envelope = await res.json();
  } catch {
    // No JSON body (e.g. some 204s) — fall through with envelope undefined.
  }

  if (!skipAuth && (res.status === 401 || res.status === 403) && SESSION_INVALID_MESSAGES.has(envelope?.error ?? '')) {
    clearToken();
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
  }

  if (!res.ok) {
    throw new ApiError(envelope?.error ?? `Request failed with status ${res.status}.`, {
      status: res.status,
      errorCode: envelope?.errorCode,
      fieldErrors: envelope?.errors,
      retryAfterSeconds: res.status === 429 ? parseRetryAfterSeconds(res) : undefined,
    });
  }

  return envelope as T;
}
