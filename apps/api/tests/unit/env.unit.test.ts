import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeMfaEncryptionKey, parseEnv } from '../../src/config/env.js';

const VALID_HEX_32_BYTES = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const VALID_BASE64_32_BYTES = randomBytes(32).toString('base64');

const VALID_BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://hra_dev:synthetic_pass@127.0.0.1:5433/hra_citas_v2',
  CSRF_SECRET: 'a'.repeat(32),
  MFA_ENCRYPTION_KEY: VALID_HEX_32_BYTES,
};

describe('Environment configuration (Zod)', () => {
  it('applies research.md canonical defaults with TRUST_PROXY=false', () => {
    const env = parseEnv(VALID_BASE_ENV);

    expect(env.TRUST_PROXY).toBe(false);
    expect(env.COOKIE_SECURE).toBe(true);
    expect(env.PASSWORD_MIN_LENGTH).toBe(12);
    expect(env.PASSWORD_MAX_LENGTH).toBe(128);
    expect(env.ARGON2_MEMORY_COST).toBe(19456);
    expect(env.ARGON2_TIME_COST).toBe(2);
    expect(env.ARGON2_PARALLELISM).toBe(1);
    expect(env.CONTACT_VERIFICATION_TTL_MINUTES).toBe(30);
    expect(env.RECOVERY_TOKEN_TTL_MINUTES).toBe(15);
    expect(env.SESSION_STANDARD_IDLE_MINUTES).toBe(30);
    expect(env.SESSION_STANDARD_ABSOLUTE_HOURS).toBe(8);
    expect(env.SESSION_PRIVILEGED_IDLE_MINUTES).toBe(15);
    expect(env.SESSION_PRIVILEGED_ABSOLUTE_HOURS).toBe(4);
    expect(env.SESSION_MFA_PENDING_MINUTES).toBe(5);
    expect(env.TOTP_DIGITS).toBe(6);
    expect(env.TOTP_PERIOD_SECONDS).toBe(30);
    expect(env.TOTP_WINDOW).toBe(1);
    expect(env.ABUSE_LOGIN_THRESHOLD).toBe(5);
    expect(env.ABUSE_RECOVERY_REQUEST_THRESHOLD).toBe(3);
  });

  it('accepts MFA_ENCRYPTION_KEY as exact 32-byte hex or canonical base64', () => {
    expect(decodeMfaEncryptionKey(VALID_HEX_32_BYTES)).toHaveLength(32);
    expect(decodeMfaEncryptionKey(VALID_BASE64_32_BYTES)).toHaveLength(32);

    const envBase64 = parseEnv({
      ...VALID_BASE_ENV,
      MFA_ENCRYPTION_KEY: VALID_BASE64_32_BYTES,
    });
    expect(envBase64.MFA_ENCRYPTION_KEY).toBe(VALID_BASE64_32_BYTES);
  });

  it('rejects invalid MFA_ENCRYPTION_KEY formats, wrong byte lengths, and placeholders', () => {
    const invalidKeys = [
      'replace_with_32_byte_hex_key_for_local_dev_only',
      'placeholder_secret_value_32_chars_min',
      'b'.repeat(32), // 32 ASCII chars != 32 decoded hex/base64 bytes
      '0123456789abcdef'.repeat(3), // 24 bytes hex
      '0123456789abcdef'.repeat(4) + 'aa', // 33 bytes hex
      randomBytes(31).toString('base64'),
      randomBytes(33).toString('base64'),
      'zzzz'.repeat(16), // non-hex 64 chars
    ];

    for (const invalidKey of invalidKeys) {
      expect(() =>
        parseEnv({
          ...VALID_BASE_ENV,
          MFA_ENCRYPTION_KEY: invalidKey,
        }),
      ).toThrow(/MFA_ENCRYPTION_KEY/);
    }
  });

  it('restricts TRUST_PROXY to false or explicit IP/CIDR addresses and rejects true/hops/keywords', () => {
    expect(parseEnv({ ...VALID_BASE_ENV, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(parseEnv({ ...VALID_BASE_ENV, TRUST_PROXY: '127.0.0.1' }).TRUST_PROXY).toEqual([
      '127.0.0.1',
    ]);
    expect(
      parseEnv({ ...VALID_BASE_ENV, TRUST_PROXY: '127.0.0.1, 10.0.0.0/8, ::1/128' }).TRUST_PROXY,
    ).toEqual(['127.0.0.1', '10.0.0.0/8', '::1/128']);

    for (const invalidTrustProxy of [
      'true',
      '1',
      '2',
      '0',
      'loopback',
      'uniquelocal',
      '10.0.0.1/33',
      '::1/129',
      '999.1.1.1',
      '127.0.0.1,',
    ]) {
      expect(() =>
        parseEnv({
          ...VALID_BASE_ENV,
          TRUST_PROXY: invalidTrustProxy,
        }),
      ).toThrow(/TRUST_PROXY/);
    }
  });

  it('rejects password and TOTP overrides incompatible with research.md and OpenAPI', () => {
    expect(() => parseEnv({ ...VALID_BASE_ENV, PASSWORD_MIN_LENGTH: '16' })).toThrow(
      /PASSWORD_MIN_LENGTH/,
    );
    expect(() => parseEnv({ ...VALID_BASE_ENV, PASSWORD_MAX_LENGTH: '256' })).toThrow(
      /PASSWORD_MAX_LENGTH/,
    );
    expect(() => parseEnv({ ...VALID_BASE_ENV, TOTP_DIGITS: '8' })).toThrow(/TOTP_DIGITS/);
    expect(() => parseEnv({ ...VALID_BASE_ENV, TOTP_PERIOD_SECONDS: '60' })).toThrow(
      /TOTP_PERIOD_SECONDS/,
    );
    expect(() => parseEnv({ ...VALID_BASE_ENV, TOTP_WINDOW: '2' })).toThrow(/TOTP_WINDOW/);
  });

  it('rejects COOKIE_SECURE=false when NODE_ENV=production', () => {
    expect(() =>
      parseEnv({
        ...VALID_BASE_ENV,
        NODE_ENV: 'production',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow(/COOKIE_SECURE=false/);

    expect(
      parseEnv({
        ...VALID_BASE_ENV,
        NODE_ENV: 'development',
        COOKIE_SECURE: 'false',
      }).COOKIE_SECURE,
    ).toBe(false);
  });

  it('rejects invalid DATABASE_URL or weak CSRF_SECRET', () => {
    expect(() =>
      parseEnv({
        ...VALID_BASE_ENV,
        DATABASE_URL: 'mysql://user:pass@127.0.0.1:3306/db',
      }),
    ).toThrow(/postgresql/);

    expect(() =>
      parseEnv({
        ...VALID_BASE_ENV,
        CSRF_SECRET: 'too-short',
      }),
    ).toThrow(/CSRF_SECRET/);
  });
});
