import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { decodeMfaEncryptionKey } from '../../config/env.js';

export const TOTP_ISSUER = 'HRA Citas V2';
export const TOTP_ALGORITHM = 'SHA1';
export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_WINDOW = 1;

const AES_256_GCM_ALGORITHM = 'aes-256-gcm';
const AES_GCM_IV_BYTES = 12; // 96 bits
const AES_GCM_AUTH_TAG_BYTES = 16; // 128 bits
const SIX_DIGIT_CODE_PATTERN = /^[0-9]{6}$/;

export interface GeneratedTotpSecret {
  secretBase32: string;
  otpauthUri: string;
  periodSeconds: typeof TOTP_PERIOD_SECONDS;
  digits: typeof TOTP_DIGITS;
}

export interface VerifyTotpOptions {
  secretBase32: string;
  code: string;
  timestampMs?: number;
  lastVerifiedStep?: bigint | null;
}

export interface VerifyTotpResult {
  valid: boolean;
  matchedStep?: bigint;
  delta?: number;
  reason?: 'INVALID_FORMAT' | 'INVALID_CODE' | 'REPLAYED_STEP';
}

export interface EncryptedTotpSecret {
  secretCiphertext: Buffer;
  secretIv: Buffer;
  secretAuthTag: Buffer;
  keyVersion: number;
}

function buildTotpInstance(secretBase32: string, label = 'account', issuer = TOTP_ISSUER) {
  return new OTPAuth.TOTP({
    issuer,
    label,
    algorithm: TOTP_ALGORITHM,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

export function generateTotpSecret(label: string, issuer = TOTP_ISSUER): GeneratedTotpSecret {
  const secret = new OTPAuth.Secret({ size: 20 });
  const secretBase32 = secret.base32;
  const totp = buildTotpInstance(secretBase32, label, issuer);

  return {
    secretBase32,
    otpauthUri: totp.toString(),
    periodSeconds: TOTP_PERIOD_SECONDS,
    digits: TOTP_DIGITS,
  };
}

export function generateTotpCode(secretBase32: string, timestampMs = Date.now()): string {
  const totp = buildTotpInstance(secretBase32);
  return totp.generate({ timestamp: timestampMs });
}

export function verifyTotpCode(options: VerifyTotpOptions): VerifyTotpResult {
  const code = options.code.trim();
  if (!SIX_DIGIT_CODE_PATTERN.test(code)) {
    return { valid: false, reason: 'INVALID_FORMAT' };
  }

  const nowMs = options.timestampMs ?? Date.now();
  const totp = buildTotpInstance(options.secretBase32);
  const delta = totp.validate({
    token: code,
    window: TOTP_WINDOW,
    timestamp: nowMs,
  });

  if (delta === null) {
    return { valid: false, reason: 'INVALID_CODE' };
  }

  const currentStep = Math.floor(nowMs / (TOTP_PERIOD_SECONDS * 1000));
  const matchedStep = BigInt(currentStep + delta);

  if (
    options.lastVerifiedStep !== null &&
    options.lastVerifiedStep !== undefined &&
    matchedStep <= options.lastVerifiedStep
  ) {
    return { valid: false, reason: 'REPLAYED_STEP', matchedStep, delta };
  }

  return {
    valid: true,
    matchedStep,
    delta,
  };
}

export function encryptTotpSecret(
  secretBase32: string,
  rawEncryptionKey: string,
  keyVersion = 1,
): EncryptedTotpSecret {
  const key = decodeMfaEncryptionKey(rawEncryptionKey);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv(AES_256_GCM_ALGORITHM, key, iv, {
    authTagLength: AES_GCM_AUTH_TAG_BYTES,
  });

  const ciphertext = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    secretCiphertext: ciphertext,
    secretIv: iv,
    secretAuthTag: authTag,
    keyVersion,
  };
}

export function decryptTotpSecret(
  encrypted: EncryptedTotpSecret,
  rawEncryptionKey: string,
): string {
  if (encrypted.secretIv.length !== AES_GCM_IV_BYTES) {
    throw new Error('IV inválido para descifrado AES-256-GCM (se requieren 12 bytes).');
  }
  if (encrypted.secretAuthTag.length !== AES_GCM_AUTH_TAG_BYTES) {
    throw new Error('Etiqueta de autenticación inválida para AES-256-GCM (se requieren 16 bytes).');
  }

  const key = decodeMfaEncryptionKey(rawEncryptionKey);
  const decipher = createDecipheriv(AES_256_GCM_ALGORITHM, key, encrypted.secretIv, {
    authTagLength: AES_GCM_AUTH_TAG_BYTES,
  });
  decipher.setAuthTag(encrypted.secretAuthTag);

  const plaintext = Buffer.concat([decipher.update(encrypted.secretCiphertext), decipher.final()]);

  return plaintext.toString('utf8');
}
