import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const OPAQUE_TOKEN_BYTES = 32;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

export interface GeneratedOpaqueToken {
  rawToken: string;
  tokenHash: string;
}

export function hashOpaqueToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function generateOpaqueToken(): GeneratedOpaqueToken {
  const rawToken = randomBytes(OPAQUE_TOKEN_BYTES).toString('base64url');
  return {
    rawToken,
    tokenHash: hashOpaqueToken(rawToken),
  };
}

export function secureCompareHexHashes(hashA: string, hashB: string): boolean {
  if (!SHA256_HEX_PATTERN.test(hashA) || !SHA256_HEX_PATTERN.test(hashB)) {
    return false;
  }
  const bufA = Buffer.from(hashA.toLowerCase(), 'hex');
  const bufB = Buffer.from(hashB.toLowerCase(), 'hex');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function verifyOpaqueTokenHash(rawToken: string, expectedTokenHash: string): boolean {
  if (!rawToken || !expectedTokenHash) {
    return false;
  }
  const computed = hashOpaqueToken(rawToken);
  return secureCompareHexHashes(computed, expectedTokenHash);
}
