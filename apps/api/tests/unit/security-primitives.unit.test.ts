import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashPassword,
  passwordNeedsRehash,
  validatePasswordPolicy,
  verifyAgainstDummyHash,
  verifyPassword,
} from '../../src/shared/security/password.js';
import {
  generateOpaqueToken,
  hashOpaqueToken,
  secureCompareHexHashes,
  verifyOpaqueTokenHash,
} from '../../src/shared/security/tokens.js';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from '../../src/shared/security/totp.js';

const TEST_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_OTHER_HEX_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const TEST_BASE64_KEY = randomBytes(32).toString('base64');

// RFC 6238 Appendix B SHA-1 test secret ("12345678901234567890" in Base32)
const RFC6238_SHA1_SECRET_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('Security primitives: Argon2id, tokens, TOTP & AES-256-GCM (T009)', () => {
  it('enforces password policy and hashes/verifies passwords with Argon2id OWASP defaults', async () => {
    expect(
      validatePasswordPolicy('HraCitas#2026!', {
        email: 'paciente1@synthetic.hra.local',
        dni: '90000001',
      }),
    ).toEqual({ valid: true, violations: [] });

    expect(validatePasswordPolicy('Short1!').valid).toBe(false);
    expect(validatePasswordPolicy('alllowercase1234').valid).toBe(false);
    expect(validatePasswordPolicy('ALLUPPERCASE1234').valid).toBe(false);
    expect(validatePasswordPolicy('NoDigitsOrSymbols').valid).toBe(false);
    expect(validatePasswordPolicy('90000001').valid).toBe(false);
    expect(
      validatePasswordPolicy('Paciente1#2026!', { email: 'paciente1@synthetic.hra.local' }).valid,
    ).toBe(false);
    expect(validatePasswordPolicy('Pass90000001!A', { dni: '90000001' }).valid).toBe(false);

    const hash = await hashPassword('HraCitas#2026!');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(hash, 'HraCitas#2026!')).toBe(true);
    expect(await verifyPassword(hash, 'WrongPassword#2026!')).toBe(false);
    expect(await verifyPassword('malformed-hash', 'HraCitas#2026!')).toBe(false);
    expect(passwordNeedsRehash(hash)).toBe(false);
    expect(passwordNeedsRehash(hash, { memoryCost: 32768 })).toBe(true);
    expect(await verifyAgainstDummyHash('anything')).toBe(false);
  });

  it('generates 32-byte opaque tokens, SHA-256 hashes, and verifies with timing-safe comparison', () => {
    const first = generateOpaqueToken();
    const second = generateOpaqueToken();

    expect(Buffer.from(first.rawToken, 'base64url')).toHaveLength(32);
    expect(first.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.rawToken).not.toBe(second.rawToken);
    expect(first.tokenHash).toBe(hashOpaqueToken(first.rawToken));

    expect(verifyOpaqueTokenHash(first.rawToken, first.tokenHash)).toBe(true);
    expect(verifyOpaqueTokenHash(second.rawToken, first.tokenHash)).toBe(false);
    expect(verifyOpaqueTokenHash('', first.tokenHash)).toBe(false);
    expect(secureCompareHexHashes(first.tokenHash, 'short')).toBe(false);
    expect(secureCompareHexHashes(first.tokenHash, 'g'.repeat(64))).toBe(false);
  });

  it('matches official RFC 6238 SHA-1 test vectors and enforces ±1 window and anti-replay', () => {
    // Official RFC 6238 SHA-1 vectors (last 6 digits of 8-digit Appendix B values)
    expect(generateTotpCode(RFC6238_SHA1_SECRET_BASE32, 59 * 1000)).toBe('287082');
    expect(generateTotpCode(RFC6238_SHA1_SECRET_BASE32, 1111111109 * 1000)).toBe('081804');
    expect(generateTotpCode(RFC6238_SHA1_SECRET_BASE32, 1234567890 * 1000)).toBe('005924');

    const generated = generateTotpSecret('admin@synthetic.hra.local');
    expect(generated.otpauthUri).toContain('otpauth://totp/');
    expect(generated.digits).toBe(6);
    expect(generated.periodSeconds).toBe(30);

    const baseTimeMs = 1_700_000_010_000;
    const prevCode = generateTotpCode(generated.secretBase32, baseTimeMs - 30_000);
    const currCode = generateTotpCode(generated.secretBase32, baseTimeMs);
    const nextCode = generateTotpCode(generated.secretBase32, baseTimeMs + 30_000);
    const tooOldCode = generateTotpCode(generated.secretBase32, baseTimeMs - 60_000);

    // Window ±1 accepted, outside window rejected
    const currResult = verifyTotpCode({
      secretBase32: generated.secretBase32,
      code: currCode,
      timestampMs: baseTimeMs,
    });
    expect(currResult.valid).toBe(true);
    expect(currResult.delta).toBe(0);
    expect(
      verifyTotpCode({
        secretBase32: generated.secretBase32,
        code: prevCode,
        timestampMs: baseTimeMs,
      }).valid,
    ).toBe(true);
    expect(
      verifyTotpCode({
        secretBase32: generated.secretBase32,
        code: nextCode,
        timestampMs: baseTimeMs,
      }).valid,
    ).toBe(true);
    expect(
      verifyTotpCode({
        secretBase32: generated.secretBase32,
        code: tooOldCode,
        timestampMs: baseTimeMs,
      }),
    ).toEqual({ valid: false, reason: 'INVALID_CODE' });
    expect(
      verifyTotpCode({
        secretBase32: generated.secretBase32,
        code: '12ab56',
        timestampMs: baseTimeMs,
      }),
    ).toEqual({ valid: false, reason: 'INVALID_FORMAT' });

    // Anti-replay: reusing same or older step must be rejected
    const replayResult = verifyTotpCode({
      secretBase32: generated.secretBase32,
      code: currCode,
      timestampMs: baseTimeMs,
      lastVerifiedStep: currResult.matchedStep,
    });
    expect(replayResult.valid).toBe(false);
    expect(replayResult.reason).toBe('REPLAYED_STEP');

    const olderStepResult = verifyTotpCode({
      secretBase32: generated.secretBase32,
      code: prevCode,
      timestampMs: baseTimeMs,
      lastVerifiedStep: currResult.matchedStep,
    });
    expect(olderStepResult.valid).toBe(false);
    expect(olderStepResult.reason).toBe('REPLAYED_STEP');

    const newerStepResult = verifyTotpCode({
      secretBase32: generated.secretBase32,
      code: nextCode,
      timestampMs: baseTimeMs,
      lastVerifiedStep: currResult.matchedStep,
    });
    expect(newerStepResult.valid).toBe(true);
  });

  it('encrypts/decrypts TOTP secrets with AES-256-GCM (96-bit IV) and rejects any tampering', () => {
    const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const enc1 = encryptTotpSecret(secret, TEST_HEX_KEY);
    const enc2 = encryptTotpSecret(secret, TEST_HEX_KEY);

    expect(enc1.secretIv).toHaveLength(12);
    expect(enc1.secretAuthTag).toHaveLength(16);
    expect(enc1.secretIv.equals(enc2.secretIv)).toBe(false);
    expect(enc1.secretCiphertext.equals(enc2.secretCiphertext)).toBe(false);
    expect(decryptTotpSecret(enc1, TEST_HEX_KEY)).toBe(secret);

    const encB64 = encryptTotpSecret(secret, TEST_BASE64_KEY);
    expect(decryptTotpSecret(encB64, TEST_BASE64_KEY)).toBe(secret);

    // Tampered ciphertext rejected
    const tamperedCiphertext = Buffer.from(enc1.secretCiphertext);
    tamperedCiphertext[0] = (tamperedCiphertext[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptTotpSecret({ ...enc1, secretCiphertext: tamperedCiphertext }, TEST_HEX_KEY),
    ).toThrow();

    // Tampered IV rejected
    const tamperedIv = Buffer.from(enc1.secretIv);
    tamperedIv[0] = (tamperedIv[0] ?? 0) ^ 0xff;
    expect(() => decryptTotpSecret({ ...enc1, secretIv: tamperedIv }, TEST_HEX_KEY)).toThrow();

    // Tampered auth tag rejected
    const tamperedTag = Buffer.from(enc1.secretAuthTag);
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptTotpSecret({ ...enc1, secretAuthTag: tamperedTag }, TEST_HEX_KEY),
    ).toThrow();

    // Wrong key rejected
    expect(() => decryptTotpSecret(enc1, TEST_OTHER_HEX_KEY)).toThrow();
  });
});
