import pino, { type DestinationStream, type Logger } from 'pino';
import { pinoHttp, type HttpLogger } from 'pino-http';
import { getCorrelationId, resolveCorrelationId } from './correlation.js';

const REDACTED_MARKER = '[REDACTED]';
const MAX_SANITIZE_DEPTH = 10;

const SENSITIVE_FIELD_NAMES = [
  'password',
  'newPassword',
  'currentPassword',
  'passwordHash',
  'password_hash',
  'token',
  'rawToken',
  'raw_token',
  'csrfToken',
  'tokenHash',
  'token_hash',
  'code',
  'totpCode',
  'verificationCode',
  'secret',
  'secretBase32',
  'secret_base32',
  'manualKey',
  'otpauthUri',
  'secretCiphertext',
  'secret_ciphertext',
  'secretIv',
  'secret_iv',
  'secretAuthTag',
  'secret_auth_tag',
  'cookie',
  'cookies',
  'authorization',
  'dni',
  'syntheticDni',
  'synthetic_dni',
  'fullName',
  'full_name',
  'previousFullName',
  'previous_full_name',
  'newFullName',
  'new_full_name',
  'value',
  'body',
  'query',
  'headers',
] as const;

const CONFIDENTIAL_KEY_PATTERN =
  /^(password|new_?password|current_?password|password_?hash|passwd|token|raw_?token|csrf_?token|token_?hash|code|totp_?code|verification_?code|mfa_?code|recovery_?code|secret|secret_?base32|manual_?key|otpauth_?uri|secret_?ciphertext|secret_?iv|secret_?auth_?tag|ciphertext|auth_?tag|private_?key|cookie|cookies|set-cookie|authorization|x-csrf-token|dni|synthetic_?dni|full_?name|previous_?full_?name|new_?full_?name|value|body|query|headers)$/i;

const SECRET_SUBSTRING_KEY_PATTERN =
  /(password|passwd|secret|token|cookie|authorization|otpauth|manual_?key|ciphertext|private_?key|dni)/i;

const INLINE_SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\$argon2(?:id|i|d)\$[^\s"'`,;]+/gi,
  /otpauth:\/\/[^\s"'`,;]+/gi,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  /(\b(?:password|passwd|token|rawToken|secret|secretBase32|csrfToken|cookie|authorization|code|dni)\s*[:=]\s*)([^\s"'`,;&}]+)/gi,
];

export const LOG_REDACT_PATHS: string[] = [
  ...SENSITIVE_FIELD_NAMES,
  ...SENSITIVE_FIELD_NAMES.map((field) => `*.${field}`),
  ...SENSITIVE_FIELD_NAMES.map((field) => `*.*.${field}`),
  'req.headers',
  'req.body',
  'req.query',
  'res.headers',
];

export function stripUrlQuery(rawUrl: string | undefined): string {
  if (!rawUrl) {
    return '/';
  }
  const cutIndex = rawUrl.search(/[?#]/);
  return cutIndex === -1 ? rawUrl : rawUrl.slice(0, cutIndex);
}

export function sanitizeLogString(input: string): string {
  let sanitized = input.replace(
    /((?:https?:\/\/[^\s"'`?]+|\/[A-Za-z0-9._~/-]+))\?[^\s"'`]+/g,
    `$1?${REDACTED_MARKER}`,
  );

  for (const pattern of INLINE_SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, (...args: unknown[]) => {
      // Preserve key prefix when regex has a capture group for key=value pairs
      if (typeof args[1] === 'string' && typeof args[2] === 'string') {
        return `${args[1]}${REDACTED_MARKER}`;
      }
      return REDACTED_MARKER;
    });
  }

  return sanitized;
}

function isConfidentialKey(key: string): boolean {
  return CONFIDENTIAL_KEY_PATTERN.test(key) || SECRET_SUBSTRING_KEY_PATTERN.test(key);
}

export function sanitizeLogValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return sanitizeLogString(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return REDACTED_MARKER;
  }
  if (depth >= MAX_SANITIZE_DEPTH) {
    return '[TRUNCATED]';
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeLogString(value.message),
      ...(value.stack ? { stack: sanitizeLogString(value.stack) } : {}),
    };
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);

    if (Array.isArray(value)) {
      return value.map((item) => sanitizeLogValue(item, depth + 1, seen));
    }

    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (isConfidentialKey(key)) {
        output[key] = REDACTED_MARKER;
      } else {
        output[key] = sanitizeLogValue(entry, depth + 1, seen);
      }
    }
    return output;
  }

  return String(value);
}

export interface CreateLoggerOptions {
  level?: string;
  destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const level = options.level ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info');

  const config: pino.LoggerOptions = {
    level,
    base: { service: 'hra-citas-v2-api' },
    redact: {
      paths: LOG_REDACT_PATHS,
      censor: REDACTED_MARKER,
    },
    serializers: {
      err(err) {
        return sanitizeLogValue(err);
      },
    },
    hooks: {
      logMethod(inputArgs, method) {
        const sanitizedArgs = inputArgs.map((arg) => sanitizeLogValue(arg)) as Parameters<
          typeof method
        >;
        return method.apply(this, sanitizedArgs);
      },
    },
    mixin() {
      const correlationId = getCorrelationId();
      return correlationId ? { correlationId } : {};
    },
  };

  return options.destination ? pino(config, options.destination) : pino(config);
}

export function createHttpLogger(logger: Logger): HttpLogger {
  return pinoHttp({
    logger,
    genReqId(req) {
      const headerValue = req.headers['x-correlation-id'];
      const candidate = Array.isArray(headerValue) ? headerValue[0] : headerValue;
      return resolveCorrelationId(candidate);
    },
    customProps() {
      const correlationId = getCorrelationId();
      return correlationId ? { correlationId } : {};
    },
    serializers: {
      req(req) {
        const path = stripUrlQuery(req.url);
        const sensitivePath =
          /^\/api\/v1\/(?:admin\/)?(?:referrals|hospital-records)(?=\/|$)/i.exec(path);
        return {
          method: req.method,
          path: sensitivePath?.[0] ?? path,
          remoteAddress: req.socket?.remoteAddress,
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
      err(err) {
        return sanitizeLogValue(err);
      },
    },
  });
}
