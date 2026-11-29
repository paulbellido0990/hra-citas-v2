import { expect, it, vi } from 'vitest';
import { verifyPrimaryPassword } from '../../src/modules/auth/login.service.js';
import { sessionCookieOptions } from '../../src/modules/auth/session.routes.js';
import {
  calculateRenewedIdleExpiry,
  calculateSessionExpirations,
} from '../../src/modules/auth/session.service.js';
import {
  getDummyHash,
  verifyAgainstDummyHash,
  verifyPassword,
} from '../../src/shared/security/password.js';

vi.mock('../../src/shared/security/password.js', () => ({
  getDummyHash: vi.fn(async () => 'dummy'),
  verifyAgainstDummyHash: vi.fn(async () => false),
  verifyPassword: vi.fn(async () => true),
}));

it('sets inactivity and absolute limits and caps renewal at absolute expiry', () => {
  const start = new Date('2026-01-01T12:00:00Z');
  const ttl = {
    standardIdleMinutes: 30,
    standardAbsoluteHours: 8,
    privilegedIdleMinutes: 15,
    privilegedAbsoluteHours: 4,
    mfaPendingMinutes: 5,
  };
  expect(calculateSessionExpirations('STANDARD', start, ttl)).toEqual({
    idleExpiresAt: new Date('2026-01-01T12:30:00Z'),
    absoluteExpiresAt: new Date('2026-01-01T20:00:00Z'),
  });
  expect(calculateSessionExpirations('MFA_PENDING', start, ttl)).toEqual({
    idleExpiresAt: new Date('2026-01-01T12:05:00Z'),
    absoluteExpiresAt: new Date('2026-01-01T12:05:00Z'),
  });
  const end = new Date('2026-01-01T20:00:00Z');
  expect(
    calculateRenewedIdleExpiry('STANDARD', new Date('2026-01-01T19:59:00Z'), end, ttl),
  ).toEqual(end);
});

it('uses the dummy hash for absent and ineligible accounts', async () => {
  expect(await verifyPrimaryPassword(null, 'synthetic')).toBe(false);
  for (const status of ['PENDING_VERIFICATION', 'SUSPENDED', 'DEACTIVATED'] as const) {
    expect(
      await verifyPrimaryPassword(
        { status, contactVerifiedAt: new Date(), passwordHash: '$argon2id$stub' },
        'synthetic',
      ),
    ).toBe(false);
  }
  expect(
    await verifyPrimaryPassword(
      { status: 'ACTIVE', contactVerifiedAt: null, passwordHash: '$argon2id$stub' },
      'synthetic',
    ),
  ).toBe(false);
  expect(
    await verifyPrimaryPassword(
      { status: 'ACTIVE', contactVerifiedAt: new Date(), passwordHash: '$argon2i$stub' },
      'synthetic',
    ),
  ).toBe(false);
  expect(verifyAgainstDummyHash).toHaveBeenCalledTimes(6);
  expect(verifyPassword).not.toHaveBeenCalled();
  expect(
    await verifyPrimaryPassword(
      { status: 'ACTIVE', contactVerifiedAt: new Date(), passwordHash: '$argon2id$stub' },
      'synthetic',
    ),
  ).toBe(true);
  expect(getDummyHash).toHaveBeenCalledTimes(7);
  expect(verifyPassword).toHaveBeenCalledWith('$argon2id$stub', 'synthetic');
});

it('uses matching set and clear cookie attributes without a Domain', () => {
  expect(sessionCookieOptions(true)).toEqual({
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
  });
  expect(sessionCookieOptions(false)).toEqual({
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    path: '/',
  });
});
