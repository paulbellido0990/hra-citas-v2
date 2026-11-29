export const CORRELATION_ID_HEADER = 'X-Correlation-Id';
export const CSRF_TOKEN_HEADER = 'X-CSRF-Token';
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface ApiErrorPayload {
  code?: string;
  message?: string;
  correlationId?: string;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly correlationId: string;
  public readonly retryAfterSeconds?: number;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    correlationId: string;
    retryAfterSeconds?: number;
  }) {
    super(options.message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code;
    this.correlationId = options.correlationId;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export interface HttpRequestOptions<TBody = unknown> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: TBody;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  correlationId?: string;
  signal?: AbortSignal;
}

export interface HttpResponseEnvelope<T> {
  status: number;
  data: T;
  correlationId: string;
  idempotencyReplayed: boolean;
}

export interface HttpClientConfig {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface HttpClient {
  getBaseUrl: () => string;
  fetchCsrfToken: (options?: { forceRefresh?: boolean }) => Promise<string>;
  invalidateCsrfToken: () => void;
  renewCsrfTokenAfterSessionRotation: () => Promise<string>;
  getCachedCsrfToken: () => string | null;
  request: <TResponse, TBody = unknown>(
    path: string,
    options?: HttpRequestOptions<TBody>,
  ) => Promise<HttpResponseEnvelope<TResponse>>;
  get: <TResponse>(
    path: string,
    options?: Omit<HttpRequestOptions<never>, 'method' | 'body'>,
  ) => Promise<HttpResponseEnvelope<TResponse>>;
  post: <TResponse, TBody = unknown>(
    path: string,
    body?: TBody,
    options?: Omit<HttpRequestOptions<TBody>, 'method' | 'body'>,
  ) => Promise<HttpResponseEnvelope<TResponse>>;
  put: <TResponse, TBody = unknown>(
    path: string,
    body?: TBody,
    options?: Omit<HttpRequestOptions<TBody>, 'method' | 'body'>,
  ) => Promise<HttpResponseEnvelope<TResponse>>;
  patch: <TResponse, TBody = unknown>(
    path: string,
    body?: TBody,
    options?: Omit<HttpRequestOptions<TBody>, 'method' | 'body'>,
  ) => Promise<HttpResponseEnvelope<TResponse>>;
  delete: <TResponse>(
    path: string,
    options?: Omit<HttpRequestOptions<never>, 'method' | 'body'>,
  ) => Promise<HttpResponseEnvelope<TResponse>>;
}

function generateUuidV4(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function resolveDefaultBaseUrl(): string {
  const configured = import.meta.env?.VITE_API_BASE_URL as string | undefined;
  if (configured && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }
  return 'http://127.0.0.1:4000/api/v1';
}

function joinUrl(baseUrl: string, path: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

async function parseJsonSafely(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return null;
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function createHttpClient(config: HttpClientConfig = {}): HttpClient {
  const baseUrl = (config.baseUrl ?? resolveDefaultBaseUrl()).replace(/\/+$/, '');
  const fetchFn: typeof fetch = config.fetchImpl ?? ((...args) => globalThis.fetch(...args));

  // Almacenamiento exclusivamente en memoria de ejecución (nunca localStorage ni sessionStorage).
  let cachedCsrfToken: string | null = null;

  const invalidateCsrfToken = (): void => {
    cachedCsrfToken = null;
  };

  const fetchCsrfToken = async (options?: { forceRefresh?: boolean }): Promise<string> => {
    if (cachedCsrfToken && !options?.forceRefresh) {
      return cachedCsrfToken;
    }

    const correlationId = generateUuidV4();
    const response = await fetchFn(joinUrl(baseUrl, '/auth/csrf-token'), {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        [CORRELATION_ID_HEADER]: correlationId,
      },
    });

    const responseCorrelationId = response.headers.get(CORRELATION_ID_HEADER) ?? correlationId;
    const payload = (await parseJsonSafely(response)) as
      { csrfToken?: unknown } | ApiErrorPayload | null;

    if (!response.ok) {
      const errBody = (payload ?? {}) as ApiErrorPayload;
      throw new ApiClientError({
        status: response.status,
        code: errBody.code ?? 'CSRF_TOKEN_FETCH_FAILED',
        message: errBody.message ?? 'No fue posible obtener el token CSRF de seguridad.',
        correlationId: errBody.correlationId ?? responseCorrelationId,
      });
    }

    const token =
      payload && typeof (payload as { csrfToken?: unknown }).csrfToken === 'string'
        ? (payload as { csrfToken: string }).csrfToken
        : null;

    if (!token) {
      throw new ApiClientError({
        status: 500,
        code: 'INVALID_CSRF_RESPONSE',
        message: 'La respuesta del servidor no incluyó un token CSRF válido.',
        correlationId: responseCorrelationId,
      });
    }

    cachedCsrfToken = token;
    return token;
  };

  const renewCsrfTokenAfterSessionRotation = async (): Promise<string> => {
    invalidateCsrfToken();
    return fetchCsrfToken({ forceRefresh: true });
  };

  const request = async <TResponse, TBody = unknown>(
    path: string,
    options: HttpRequestOptions<TBody> = {},
  ): Promise<HttpResponseEnvelope<TResponse>> => {
    const method = (options.method ?? 'GET').toUpperCase();
    const correlationId = options.correlationId ?? generateUuidV4();

    const headers: Record<string, string> = {
      Accept: 'application/json',
      [CORRELATION_ID_HEADER]: correlationId,
      ...(options.headers ?? {}),
    };

    if (options.idempotencyKey) {
      headers[IDEMPOTENCY_KEY_HEADER] = options.idempotencyKey;
    }

    if (MUTATING_METHODS.has(method)) {
      const csrfToken = await fetchCsrfToken();
      headers[CSRF_TOKEN_HEADER] = csrfToken;
    }

    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(options.body);
    }

    const response = await fetchFn(joinUrl(baseUrl, path), {
      method,
      credentials: 'include',
      cache: 'no-store',
      headers,
      body: serializedBody,
      signal: options.signal,
    });

    const responseCorrelationId = response.headers.get(CORRELATION_ID_HEADER) ?? correlationId;
    const payload = await parseJsonSafely(response);

    if (!response.ok) {
      const errBody = (payload ?? {}) as ApiErrorPayload;
      const retryAfterRaw = response.headers.get('Retry-After');
      const retryAfterSeconds =
        retryAfterRaw && /^\d+$/.test(retryAfterRaw) ? Number(retryAfterRaw) : undefined;

      if (response.status === 403 && errBody.code === 'CSRF_FORBIDDEN') {
        invalidateCsrfToken();
      }

      throw new ApiClientError({
        status: response.status,
        code: errBody.code ?? `HTTP_${response.status}`,
        message: errBody.message ?? 'La operación no pudo completarse.',
        correlationId: errBody.correlationId ?? responseCorrelationId,
        retryAfterSeconds,
      });
    }

    return {
      status: response.status,
      data: payload as TResponse,
      correlationId: responseCorrelationId,
      idempotencyReplayed: response.headers.get('Idempotency-Replayed') === 'true',
    };
  };

  return {
    getBaseUrl: () => baseUrl,
    fetchCsrfToken,
    invalidateCsrfToken,
    renewCsrfTokenAfterSessionRotation,
    getCachedCsrfToken: () => cachedCsrfToken,
    request,
    get: (path, options) => request(path, { ...options, method: 'GET' }),
    post: (path, body, options) => request(path, { ...options, method: 'POST', body }),
    put: (path, body, options) => request(path, { ...options, method: 'PUT', body }),
    patch: (path, body, options) => request(path, { ...options, method: 'PATCH', body }),
    delete: (path, options) => request(path, { ...options, method: 'DELETE' }),
  };
}

export const httpClient = createHttpClient();
