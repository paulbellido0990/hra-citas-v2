import { isIP } from 'node:net';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

// TEST children receive an explicit environment; never merge a personal .env.
if (process.env.NODE_ENV !== 'test' && process.env.SPEC009_RUN_ID === undefined) {
  dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });
}

const PLACEHOLDER_PATTERN = /(replace_with|change_me|example|placeholder)/i;
const HEX_32_BYTES_PATTERN = /^[0-9a-fA-F]{64}$/;
const BASE64_32_BYTES_PATTERN = /^[A-Za-z0-9+/]{43}=$/;
const reportSealKey = z
  .string()
  .regex(/^[a-f0-9]{64}$/, 'REPORT_SEAL_KEY requiere 64 caracteres hexadecimales en minúscula.');

export function decodeMfaEncryptionKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_PATTERN.test(trimmed)) {
    throw new Error(
      'MFA_ENCRYPTION_KEY no puede estar vacía ni usar marcadores de ejemplo; proporcione 32 bytes en hex (64 caracteres) o base64 estándar.',
    );
  }

  if (HEX_32_BYTES_PATTERN.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  if (BASE64_32_BYTES_PATTERN.test(trimmed)) {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32 && decoded.toString('base64') === trimmed) {
      return decoded;
    }
  }

  throw new Error(
    'MFA_ENCRYPTION_KEY debe decodificarse a exactamente 32 bytes válidos en formato hex (64 caracteres) o base64 estándar.',
  );
}

function isValidIpOrCidr(entry: string): boolean {
  const parts = entry.split('/');
  if (parts.length === 1) {
    return isIP(entry) !== 0;
  }
  if (parts.length !== 2) {
    return false;
  }

  const [ip, prefixRaw] = parts;
  if (!ip || !prefixRaw || !/^(0|[1-9]\d*)$/.test(prefixRaw)) {
    return false;
  }

  const ipVersion = isIP(ip);
  if (ipVersion === 0) {
    return false;
  }

  const prefix = Number(prefixRaw);
  return ipVersion === 4 ? prefix <= 32 : prefix <= 128;
}

const booleanStringSchema = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return value;
}, z.boolean());

const trustProxySchema = z
  .unknown()
  .optional()
  .transform<false | string[]>((value, ctx) => {
    if (value === undefined || value === '' || value === false) {
      return false;
    }

    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed === '' || trimmed.toLowerCase() === 'false') {
        return false;
      }

      if (trimmed.toLowerCase() === 'true' || /^\d+$/.test(trimmed)) {
        ctx.addIssue({
          code: 'custom',
          message:
            'TRUST_PROXY solo permite false o una lista explícita de direcciones IP/CIDR confiables (no true ni cantidad de saltos).',
        });
        return z.NEVER;
      }

      const entries = trimmed.split(',').map((entry) => entry.trim());
      if (entries.length === 0 || entries.some((entry) => !entry || !isValidIpOrCidr(entry))) {
        ctx.addIssue({
          code: 'custom',
          message:
            'TRUST_PROXY debe contener únicamente direcciones IP o bloques CIDR válidos separados por comas (ej. 127.0.0.1,10.0.0.0/8).',
        });
        return z.NEVER;
      }

      return entries;
    }

    ctx.addIssue({
      code: 'custom',
      message:
        'TRUST_PROXY solo permite false o direcciones IP/CIDR confiables explícitas (no true ni cantidad de saltos).',
    });
    return z.NEVER;
  });

const mfaEncryptionKeySchema = z.string().superRefine((value, ctx) => {
  try {
    decodeMfaEncryptionKey(value);
  } catch (error) {
    ctx.addIssue({
      code: 'custom',
      message: error instanceof Error ? error.message : 'MFA_ENCRYPTION_KEY inválida.',
    });
  }
});

const exactContractInt = (expected: number, name: string) =>
  z.coerce
    .number()
    .int()
    .default(expected)
    .refine(
      (value) => value === expected,
      `${name} debe permanecer en ${expected} para mantener compatibilidad con research.md y contracts/auth-openapi.yaml`,
    );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_HOST: z.string().min(1).default('127.0.0.1'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    WEB_BASE_URL: z.string().url().default('http://127.0.0.1:5173'),
    DATABASE_URL: z
      .string()
      .min(1)
      .refine(
        (value) => value.startsWith('postgresql://') || value.startsWith('postgres://'),
        'DATABASE_URL debe usar el esquema postgresql:// o postgres://',
      ),
    TRUST_PROXY: trustProxySchema,
    COOKIE_SECURE: booleanStringSchema.default(true),
    CSRF_SECRET: z.string().min(32, 'CSRF_SECRET debe tener al menos 32 caracteres'),
    MFA_ENCRYPTION_KEY: mfaEncryptionKeySchema,
    REPORT_SEAL_KEY: reportSealKey.optional(),
    MAIL_DELIVERY_MODE: z.enum(['synthetic', 'smtp']).default('synthetic'),
    SMTP_HOST: z.string().min(1).default('127.0.0.1'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    SMTP_SECURE: booleanStringSchema.default(false),
    SMTP_USER: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(1).optional(),
    ),
    SMTP_PASS: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(1).optional(),
    ),
    MAIL_FROM: z.email().max(254).default('no-reply@hracitas.app'),
    SYNTHETIC_EMAIL_DOMAIN: z.string().min(3).default('synthetic.hra.local'),

    // Parámetros canónicos alineados con specs/001-auth-roles/research.md §2 y contracts/auth-openapi.yaml
    PASSWORD_MIN_LENGTH: exactContractInt(12, 'PASSWORD_MIN_LENGTH'),
    PASSWORD_MAX_LENGTH: exactContractInt(128, 'PASSWORD_MAX_LENGTH'),
    ARGON2_MEMORY_COST: z.coerce.number().int().min(19456).default(19456),
    ARGON2_TIME_COST: z.coerce.number().int().min(2).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).default(1),
    CONTACT_VERIFICATION_TTL_MINUTES: z.coerce.number().int().positive().default(30),
    RECOVERY_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(15),
    SESSION_STANDARD_IDLE_MINUTES: z.coerce.number().int().positive().default(30),
    SESSION_STANDARD_ABSOLUTE_HOURS: z.coerce.number().int().positive().default(8),
    SESSION_PRIVILEGED_IDLE_MINUTES: z.coerce.number().int().positive().default(15),
    SESSION_PRIVILEGED_ABSOLUTE_HOURS: z.coerce.number().int().positive().default(4),
    SESSION_MFA_PENDING_MINUTES: z.coerce.number().int().positive().default(5),
    TOTP_PERIOD_SECONDS: exactContractInt(30, 'TOTP_PERIOD_SECONDS'),
    TOTP_DIGITS: exactContractInt(6, 'TOTP_DIGITS'),
    TOTP_WINDOW: exactContractInt(1, 'TOTP_WINDOW'),
    ABUSE_LOGIN_THRESHOLD: z.coerce.number().int().positive().default(5),
    ABUSE_LOGIN_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
    ABUSE_LOGIN_BLOCK_MINUTES: z.coerce.number().int().positive().default(15),
    ABUSE_REGISTER_THRESHOLD: z.coerce.number().int().positive().default(5),
    ABUSE_REGISTER_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
    ABUSE_REGISTER_BLOCK_MINUTES: z.coerce.number().int().positive().default(15),
    ABUSE_MFA_THRESHOLD: z.coerce.number().int().positive().default(5),
    ABUSE_MFA_WINDOW_MINUTES: z.coerce.number().int().positive().default(10),
    ABUSE_MFA_BLOCK_MINUTES: z.coerce.number().int().positive().default(15),
    ABUSE_RECOVERY_REQUEST_THRESHOLD: z.coerce.number().int().positive().default(3),
    ABUSE_RECOVERY_CONFIRM_THRESHOLD: z.coerce.number().int().positive().default(5),
    ABUSE_RECOVERY_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
    ABUSE_RECOVERY_BLOCK_MINUTES: z.coerce.number().int().positive().default(15),

    // SPEC-011: Adaptador de consulta autorizada de DNI (modo live requiere autorización explícita)
    DNI_ADAPTER_LIVE_AUTHORIZED: booleanStringSchema.default(false),
    DNI_ADAPTER_MODE: z
      .preprocess(
        (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
        z.enum(['stub', 'live'], {
          message:
            "DNI_ADAPTER_MODE solo admite 'stub' en la versión entregable de SPEC-011; 'sandbox' y 'live' están prohibidos salvo DNI_ADAPTER_LIVE_AUTHORIZED=true.",
        }),
      )
      .default('stub'),
    TURNSTILE_SITE_KEY: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(10).optional(),
    ),
    TURNSTILE_SECRET_KEY: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(10).optional(),
    ),
    DNI_ADAPTER_BASE_URL: z
      .string()
      .default('http://127.0.0.1:8000')
      .superRefine((raw, ctx) => {
        let parsed: URL;
        try {
          parsed = new URL(raw);
        } catch {
          ctx.addIssue({
            code: 'custom',
            message: 'DNI_ADAPTER_BASE_URL debe ser una URL interna válida.',
          });
          return;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          ctx.addIssue({
            code: 'custom',
            message: 'DNI_ADAPTER_BASE_URL solo admite esquemas http o https.',
          });
        }
        if (parsed.username || parsed.password || parsed.search || parsed.hash) {
          ctx.addIssue({
            code: 'custom',
            message:
              'DNI_ADAPTER_BASE_URL no puede contener credenciales embebidas, query ni fragmento.',
          });
        }
        if (parsed.pathname !== '/' && parsed.pathname !== '') {
          ctx.addIssue({
            code: 'custom',
            message: 'DNI_ADAPTER_BASE_URL no puede incluir rutas arbitrarias.',
          });
        }
        const allowedHosts = new Set(['dni-adapter', '127.0.0.1', 'localhost', '[::1]']);
        if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
          ctx.addIssue({
            code: 'custom',
            message:
              'DNI_ADAPTER_BASE_URL solo permite el servicio interno dni-adapter o loopback explícito de desarrollo/pruebas.',
          });
        }
      }),
    DNI_ADAPTER_INTERNAL_SECRET: z
      .string()
      .min(32, 'DNI_ADAPTER_INTERNAL_SECRET debe tener al menos 32 caracteres.')
      .refine(
        (value) => !PLACEHOLDER_PATTERN.test(value),
        'DNI_ADAPTER_INTERNAL_SECRET no puede usar marcadores de ejemplo.',
      )
      .optional(),
    DNI_PROVENANCE_SEAL_KEY: z
      .string()
      .regex(
        /^[a-f0-9]{64}$/,
        'DNI_PROVENANCE_SEAL_KEY requiere 64 caracteres hexadecimales en minúscula.',
      )
      .refine(
        (value) => !PLACEHOLDER_PATTERN.test(value),
        'DNI_PROVENANCE_SEAL_KEY no puede usar marcadores de ejemplo.',
      )
      .optional(),
    DNI_ADAPTER_DAILY_QUOTA: z.coerce.number().int().min(1).max(10000).default(100),
    DNI_ADAPTER_ABUSE_THRESHOLD: exactContractInt(11, 'DNI_ADAPTER_ABUSE_THRESHOLD'),
    DNI_ADAPTER_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(8),
    DNI_ADAPTER_TIMEOUT_MS: z.coerce.number().int().min(500).max(3500).default(3500),
    // SPEC-012 — Adaptador auxiliar de Asistente Virtual Administrativo (Gemini real requiere autorización explícita)
    AI_ASSISTANT_GEMINI_AUTHORIZED: booleanStringSchema.default(false),
    AI_ASSISTANT_MODE: z.enum(['stub', 'faq_fallback', 'gemini']).default('stub'),
    AI_ASSISTANT_BASE_URL: z
      .string()
      .default('http://ai-assistant:8001')
      .superRefine((raw, ctx) => {
        let parsed: URL;
        try {
          parsed = new URL(raw);
        } catch {
          ctx.addIssue({
            code: 'custom',
            message: 'AI_ASSISTANT_BASE_URL debe ser una URL interna válida.',
          });
          return;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          ctx.addIssue({
            code: 'custom',
            message: 'AI_ASSISTANT_BASE_URL solo admite esquemas http o https.',
          });
        }
        if (parsed.username || parsed.password || parsed.search || parsed.hash) {
          ctx.addIssue({
            code: 'custom',
            message:
              'AI_ASSISTANT_BASE_URL no puede contener credenciales embebidas, query ni fragmento.',
          });
        }
        if (parsed.pathname !== '/' && parsed.pathname !== '') {
          ctx.addIssue({
            code: 'custom',
            message: 'AI_ASSISTANT_BASE_URL no puede incluir rutas arbitrarias.',
          });
        }
        const allowedHosts = new Set(['ai-assistant', '127.0.0.1', 'localhost', '[::1]']);
        if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
          ctx.addIssue({
            code: 'custom',
            message:
              'AI_ASSISTANT_BASE_URL solo permite el servicio interno ai-assistant o loopback explícito de desarrollo/pruebas.',
          });
        }
      }),
    AI_ASSISTANT_INTERNAL_SECRET: z
      .string()
      .min(32, 'AI_ASSISTANT_INTERNAL_SECRET debe tener al menos 32 caracteres.')
      .refine(
        (value) => !PLACEHOLDER_PATTERN.test(value),
        'AI_ASSISTANT_INTERNAL_SECRET no puede usar marcadores de ejemplo.',
      )
      .optional(),
    AI_ASSISTANT_DAILY_QUOTA: z.coerce.number().int().min(1).max(200).default(20),
    AI_ASSISTANT_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(2).default(2),
    AI_ASSISTANT_TURN_TIMEOUT_MS: z.coerce.number().int().min(2500).max(12000).default(12000),
    AI_ASSISTANT_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1500).max(10000).default(10000),
    AI_ASSISTANT_RPM_LIMIT: z.coerce.number().int().min(1).max(15).default(5),
    AI_ASSISTANT_TPM_LIMIT: z.coerce.number().int().min(1024).max(250000).default(20000),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production' && !data.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE=false está prohibido cuando NODE_ENV=production',
      });
    }
    if (data.MAIL_DELIVERY_MODE === 'smtp') {
      if (data.NODE_ENV === 'test') {
        ctx.addIssue({
          code: 'custom',
          path: ['MAIL_DELIVERY_MODE'],
          message: 'MAIL_DELIVERY_MODE=smtp está prohibido en NODE_ENV=test.',
        });
      }
      if (!data.SMTP_USER || PLACEHOLDER_PATTERN.test(data.SMTP_USER)) {
        ctx.addIssue({
          code: 'custom',
          path: ['SMTP_USER'],
          message: 'SMTP_USER es obligatorio y sin marcadores cuando MAIL_DELIVERY_MODE=smtp.',
        });
      }
      if (!data.SMTP_PASS || PLACEHOLDER_PATTERN.test(data.SMTP_PASS)) {
        ctx.addIssue({
          code: 'custom',
          path: ['SMTP_PASS'],
          message: 'SMTP_PASS es obligatorio y sin marcadores cuando MAIL_DELIVERY_MODE=smtp.',
        });
      }
      if (
        data.NODE_ENV === 'production' &&
        ['127.0.0.1', 'localhost', '::1', 'mailpit'].includes(data.SMTP_HOST.trim().toLowerCase())
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['SMTP_HOST'],
          message: 'SMTP_HOST debe apuntar a un relay TLS real cuando MAIL_DELIVERY_MODE=smtp.',
        });
      }
    }
    if (data.DNI_ADAPTER_MODE === 'live' && !data.DNI_ADAPTER_LIVE_AUTHORIZED) {
      ctx.addIssue({
        code: 'custom',
        path: ['DNI_ADAPTER_MODE'],
        message:
          "DNI_ADAPTER_MODE solo admite 'stub' en la versión entregable de SPEC-011; 'live' requiere DNI_ADAPTER_LIVE_AUTHORIZED=true.",
      });
    }
    if (
      data.NODE_ENV === 'production' &&
      new URL(data.DNI_ADAPTER_BASE_URL).hostname.toLowerCase() !== 'dni-adapter'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['DNI_ADAPTER_BASE_URL'],
        message:
          'En NODE_ENV=production, DNI_ADAPTER_BASE_URL solo puede apuntar al servicio interno dni-adapter.',
      });
    }
    if (
      data.DNI_ADAPTER_INTERNAL_SECRET !== undefined &&
      data.DNI_ADAPTER_INTERNAL_SECRET === data.CSRF_SECRET
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['DNI_ADAPTER_INTERNAL_SECRET'],
        message: 'DNI_ADAPTER_INTERNAL_SECRET debe ser distinto de CSRF_SECRET.',
      });
    }
    if (
      data.DNI_PROVENANCE_SEAL_KEY !== undefined &&
      data.REPORT_SEAL_KEY !== undefined &&
      data.DNI_PROVENANCE_SEAL_KEY === data.REPORT_SEAL_KEY
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['DNI_PROVENANCE_SEAL_KEY'],
        message: 'DNI_PROVENANCE_SEAL_KEY debe ser distinto de REPORT_SEAL_KEY.',
      });
    }
    if (
      data.DNI_PROVENANCE_SEAL_KEY !== undefined &&
      data.DNI_ADAPTER_INTERNAL_SECRET !== undefined &&
      data.DNI_PROVENANCE_SEAL_KEY === data.DNI_ADAPTER_INTERNAL_SECRET
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['DNI_PROVENANCE_SEAL_KEY'],
        message: 'DNI_PROVENANCE_SEAL_KEY debe ser distinto de DNI_ADAPTER_INTERNAL_SECRET.',
      });
    }
    if (data.AI_ASSISTANT_MODE === 'gemini' && !data.AI_ASSISTANT_GEMINI_AUTHORIZED) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_ASSISTANT_MODE'],
        message:
          'AI_ASSISTANT_MODE=gemini está deshabilitado en entornos entregables hasta acreditar Gate B1 (T050) o activar AI_ASSISTANT_GEMINI_AUTHORIZED=true.',
      });
    }
    if (data.AI_ASSISTANT_DAILY_QUOTA > 20 && !data.AI_ASSISTANT_GEMINI_AUTHORIZED) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_ASSISTANT_DAILY_QUOTA'],
        message: 'AI_ASSISTANT_DAILY_QUOTA > 20 requiere AI_ASSISTANT_GEMINI_AUTHORIZED=true.',
      });
    }
    if (
      data.NODE_ENV === 'production' &&
      new URL(data.AI_ASSISTANT_BASE_URL).hostname.toLowerCase() !== 'ai-assistant'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_ASSISTANT_BASE_URL'],
        message:
          'En NODE_ENV=production, AI_ASSISTANT_BASE_URL solo puede apuntar al servicio interno ai-assistant.',
      });
    }
    if (data.AI_ASSISTANT_HTTP_TIMEOUT_MS > data.AI_ASSISTANT_TURN_TIMEOUT_MS - 1000) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_ASSISTANT_HTTP_TIMEOUT_MS'],
        message:
          'AI_ASSISTANT_HTTP_TIMEOUT_MS debe dejar al menos 1000 ms de margen dentro de AI_ASSISTANT_TURN_TIMEOUT_MS.',
      });
    }
    if (data.AI_ASSISTANT_INTERNAL_SECRET !== undefined) {
      if (data.AI_ASSISTANT_INTERNAL_SECRET === data.CSRF_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_ASSISTANT_INTERNAL_SECRET'],
          message: 'AI_ASSISTANT_INTERNAL_SECRET debe ser distinto de CSRF_SECRET.',
        });
      }
      if (
        data.DNI_ADAPTER_INTERNAL_SECRET !== undefined &&
        data.AI_ASSISTANT_INTERNAL_SECRET === data.DNI_ADAPTER_INTERNAL_SECRET
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_ASSISTANT_INTERNAL_SECRET'],
          message: 'AI_ASSISTANT_INTERNAL_SECRET debe ser distinto de DNI_ADAPTER_INTERNAL_SECRET.',
        });
      }
      if (
        data.DNI_PROVENANCE_SEAL_KEY !== undefined &&
        data.AI_ASSISTANT_INTERNAL_SECRET === data.DNI_PROVENANCE_SEAL_KEY
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_ASSISTANT_INTERNAL_SECRET'],
          message: 'AI_ASSISTANT_INTERNAL_SECRET debe ser distinto de DNI_PROVENANCE_SEAL_KEY.',
        });
      }
      if (
        data.REPORT_SEAL_KEY !== undefined &&
        data.AI_ASSISTANT_INTERNAL_SECRET === data.REPORT_SEAL_KEY
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_ASSISTANT_INTERNAL_SECRET'],
          message: 'AI_ASSISTANT_INTERNAL_SECRET debe ser distinto de REPORT_SEAL_KEY.',
        });
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

export function requireReportSealConfiguration(env: AppEnv) {
  if (env.REPORT_SEAL_KEY === undefined && env.NODE_ENV === 'test') return;
  if (!reportSealKey.safeParse(env.REPORT_SEAL_KEY).success) {
    throw new Error('REPORT_SEAL_KEY requiere 32 bytes aleatorios en hex minúscula.');
  }
}

export function parseEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  if (source.SPEC009_RUN_ID !== undefined) parseSpec009Configuration(source);
  return envSchema.parse(source);
}

const spec009Int = (value: number) => z.coerce.number().int().pipe(z.literal(value)).default(value);
const spec009Schema = z.object({
  NODE_ENV: z.literal('test'),
  SPEC009_RUN_ID: z.uuidv4(),
  CACHE_MODE: z.enum(['off', 'shared']),
  CACHE_NAMESPACE: z.string(),
  DATABASE_URL: z.string(),
  REDIS_URL: z.string(),
  CSRF_SECRET: z.string().min(32),
  MFA_ENCRYPTION_KEY: mfaEncryptionKeySchema,
  REPORT_SEAL_KEY: reportSealKey,
  PG_POOL_MAX: spec009Int(24),
  PG_DEDICATED_MAX: spec009Int(3),
  PG_MAX_CONNECTIONS: spec009Int(80),
  PG_CHECKOUT_MS: spec009Int(1000),
  HTTP_ACTIVE_MAX: spec009Int(256),
  HTTP_WAIT_MAX: spec009Int(128),
  HTTP_WAIT_MS: spec009Int(100),
  CACHE_ENTRY_BYTES: spec009Int(65536),
  CACHE_KEY_MAX: spec009Int(4096),
  REDIS_MAXMEMORY: spec009Int(256 * 1024 * 1024),
  REDIS_CONTAINER_MEMORY: spec009Int(512 * 1024 * 1024),
  REDIS_DATA_CLIENTS: spec009Int(4),
  REDIS_PROBE_CLIENTS: spec009Int(1),
  REDIS_MAXCLIENTS: spec009Int(32),
  REDIS_COMMAND_DEADLINE_MS: spec009Int(750),
  REDIS_REQUEST_BUDGET_MS: spec009Int(850),
  REDIS_PUBLICATION_BUDGET_MS: spec009Int(1250),
  REDIS_CONNECT_MS: spec009Int(250),
  REDIS_PROBE_INTERVAL_MS: spec009Int(250),
  REDIS_OFFLINE_QUEUE: booleanStringSchema.pipe(z.literal(false)).default(false),
  REDIS_IN_REQUEST_RETRY: spec009Int(0),
  REDIS_QUEUE_MAX: spec009Int(64),
  REDIS_ADMITTED_PER_CONNECTION: spec009Int(16),
  REFRESH_ACTIVE: spec009Int(8),
  REFRESH_QUEUE: spec009Int(16),
  COALESCE_KEYS: spec009Int(128),
  COALESCE_WAITERS_PER_KEY: spec009Int(32),
  COALESCE_WAIT_MS: spec009Int(100),
  CATALOG_TTL_MAX: spec009Int(1800),
  OFFER_TTL_MAX: spec009Int(5),
  EMPTY_TTL_MAX: spec009Int(5),
  REDIS_REFILL_LOCK_MS: spec009Int(1500),
  SHUTDOWN_REDIS_DRAIN_MS: spec009Int(250),
});

export function parseSpec009Configuration(
  source: Record<string, string | undefined>,
  nodeVersion = process.versions.node,
) {
  if (!/^24\.\d+\.\d+$/.test(nodeVersion)) throw new Error('SPEC-009 requires Node 24 LTS.');
  const value = spec009Schema.parse(source);
  // Do not include rejected URLs or Zod input values in public errors/evidence.
  try {
    const database = new URL(value.DATABASE_URL);
    const redis = new URL(value.REDIS_URL);
    const ownedPort = (url: URL) =>
      /^\d+$/.test(url.port) && +url.port >= 49152 && +url.port <= 65535;
    if (
      value.CACHE_NAMESPACE !== `hra:spec009:${value.SPEC009_RUN_ID}:v1` ||
      !['postgres:', 'postgresql:'].includes(database.protocol) ||
      database.hostname !== '127.0.0.1' ||
      database.pathname !== `/hra_test_spec009_${value.SPEC009_RUN_ID.replaceAll('-', '')}` ||
      database.search !== '' ||
      database.hash !== '' ||
      !ownedPort(database) ||
      !['redis:', 'rediss:'].includes(redis.protocol) ||
      redis.hostname !== '127.0.0.1' ||
      redis.pathname !== '/0' ||
      redis.search !== '' ||
      redis.hash !== '' ||
      !ownedPort(redis) ||
      database.port === redis.port
    )
      throw new Error();
  } catch {
    throw new Error('Invalid explicit SPEC-009 destination or namespace.');
  }
  return value;
}

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
