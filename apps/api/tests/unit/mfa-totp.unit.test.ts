import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { acceptsMfaStep } from '../../src/modules/auth/mfa.service.js';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpCode,
  verifyTotpCode,
} from '../../src/shared/security/totp.js';

// RFC 6238 Appendix B public SHA1 vector, truncated to six digits per SPEC-001.
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
it('matches RFC 6238 and rejects steps outside the approved window or already accepted', () => {
  expect(generateTotpCode(secret, 59_000)).toBe('287082');
  expect(verifyTotpCode({ secretBase32: secret, code: '287082', timestampMs: 120_000 }).valid).toBe(
    false,
  );
  expect(acceptsMfaStep(secret, '287082', 59_000, null)).toBe(1n);
  expect(acceptsMfaStep(secret, '287082', 59_000, 1n)).toBeNull();
  expect(acceptsMfaStep(secret, '287082', 60_000, 2n)).toBeNull();
});
it('encrypts using fresh IVs and rejects tampered ciphertext', () => {
  const key = randomBytes(32).toString('hex');
  const first = encryptTotpSecret(secret, key);
  const second = encryptTotpSecret(secret, key);
  expect(first.secretIv).not.toEqual(second.secretIv);
  expect(first.secretIv).toHaveLength(12);
  expect(first.secretAuthTag).toHaveLength(16);
  expect(first.secretCiphertext.toString()).not.toContain(secret);
  expect(decryptTotpSecret(first, key)).toBe(secret);
  first.secretCiphertext[0]! ^= 1;
  expect(() => decryptTotpSecret(first, key)).toThrow();
});
