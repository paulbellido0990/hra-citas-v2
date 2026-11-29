import argon2 from 'argon2';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export interface PasswordHashOptions {
  memoryCost?: number;
  timeCost?: number;
  parallelism?: number;
}

export const DEFAULT_ARGON2_OPTIONS: Required<PasswordHashOptions> = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

export interface PasswordPolicyContext {
  email?: string;
  dni?: string;
}

export interface PasswordPolicyResult {
  valid: boolean;
  violations: string[];
}

export function validatePasswordPolicy(
  password: string,
  context: PasswordPolicyContext = {},
): PasswordPolicyResult {
  const violations: string[] = [];

  if (password.length < PASSWORD_MIN_LENGTH) {
    violations.push(`La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    violations.push(`La contraseña no puede superar ${PASSWORD_MAX_LENGTH} caracteres.`);
  }
  if (!/[A-Z]/.test(password)) {
    violations.push('La contraseña debe incluir al menos una letra mayúscula.');
  }
  if (!/[a-z]/.test(password)) {
    violations.push('La contraseña debe incluir al menos una letra minúscula.');
  }
  if (!/[0-9]|[^A-Za-z0-9]/.test(password)) {
    violations.push('La contraseña debe incluir al menos un dígito o símbolo.');
  }
  if (/^\d{8}$/.test(password.trim())) {
    violations.push('Un DNI no es una contraseña válida.');
  }

  const lowered = password.toLowerCase();
  if (context.email) {
    const emailLower = context.email.trim().toLowerCase();
    const localPart = emailLower.split('@')[0] ?? '';
    if (emailLower && lowered.includes(emailLower)) {
      violations.push('La contraseña no puede coincidir ni contener el correo electrónico.');
    } else if (localPart.length >= 4 && lowered.includes(localPart)) {
      violations.push('La contraseña no puede contener la parte local del correo electrónico.');
    }
  }

  if (context.dni) {
    const dniClean = context.dni.trim().toLowerCase();
    if (dniClean.length >= 6 && lowered.includes(dniClean)) {
      violations.push('La contraseña no puede coincidir ni contener el DNI.');
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}

export async function hashPassword(
  password: string,
  options: PasswordHashOptions = {},
): Promise<string> {
  const resolved = { ...DEFAULT_ARGON2_OPTIONS, ...options };
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: resolved.memoryCost,
    timeCost: resolved.timeCost,
    parallelism: resolved.parallelism,
  });
}

export async function verifyPassword(hash: string, candidate: string): Promise<boolean> {
  if (!hash || !candidate) {
    return false;
  }
  try {
    return await argon2.verify(hash, candidate);
  } catch {
    return false;
  }
}

export function passwordNeedsRehash(hash: string, options: PasswordHashOptions = {}): boolean {
  const resolved = { ...DEFAULT_ARGON2_OPTIONS, ...options };
  return argon2.needsRehash(hash, {
    memoryCost: resolved.memoryCost,
    timeCost: resolved.timeCost,
    parallelism: resolved.parallelism,
  });
}

let cachedDummyHashPromise: Promise<string> | null = null;

export function getDummyHash(): Promise<string> {
  if (!cachedDummyHashPromise) {
    cachedDummyHashPromise = hashPassword('HraSyntheticDummy!2026#TimingMitigation');
  }
  return cachedDummyHashPromise;
}

export async function verifyAgainstDummyHash(candidate: string): Promise<false> {
  const dummyHash = await getDummyHash();
  await verifyPassword(dummyHash, candidate || 'invalid');
  return false;
}
