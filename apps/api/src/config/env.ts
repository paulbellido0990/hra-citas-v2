import { isIP } from 'node:net';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });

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
    SMTP_HOST: z.string().min(1).default('127.0.0.1'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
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
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production' && !data.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE=false está prohibido cuando NODE_ENV=production',
      });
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
  return envSchema.parse(source);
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
