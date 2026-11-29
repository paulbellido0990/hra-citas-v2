import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { HRA_ROLE_PERMISSIONS } from '../../prisma/seeds/synthetic.seed.js';
import {
  assertOtherAccount,
  hasHraPermission,
  permitsStatusChange,
} from '../../src/modules/access-control/rbac-policy.js';

it('uses the seeded resource/action matrix and denies unknown and external operations', () => {
  expect(
    hasHraPermission(HRA_ROLE_PERMISSIONS.PACIENTE, 'hospital_record', 'read_own_linked'),
  ).toBe(true);
  expect(hasHraPermission(HRA_ROLE_PERMISSIONS.PACIENTE, 'hospital_record', 'link_account')).toBe(
    false,
  );
  expect(hasHraPermission(HRA_ROLE_PERMISSIONS.ADMISION_HRA, 'role_assignment', 'manage')).toBe(
    false,
  );
  expect(hasHraPermission(HRA_ROLE_PERMISSIONS.ADMIN_SEGURIDAD, 'role_assignment', 'manage')).toBe(
    true,
  );
  expect(
    hasHraPermission(HRA_ROLE_PERMISSIONS.ADMIN_SEGURIDAD, 'referring_hospital', 'manage'),
  ).toBe(false);
  expect(
    hasHraPermission(
      [{ resource: 'referring_hospital', action: 'manage' }],
      'referring_hospital',
      'manage',
    ),
  ).toBe(false);
  expect(hasHraPermission([], 'digital_account', 'manage_status')).toBe(false);
});

it('rejects self-administration even with alternative UUID casing and preserves status rules', () => {
  const actor = randomUUID();
  expect(() => assertOtherAccount(actor, actor.toUpperCase())).toThrow(
    expect.objectContaining({ statusCode: 403 }),
  );
  expect(() => assertOtherAccount(actor, randomUUID())).not.toThrow();
  expect(permitsStatusChange('PENDING_VERIFICATION', 'ACTIVE')).toBe(false);
  expect(permitsStatusChange('ACTIVE', 'SUSPENDED')).toBe(true);
  expect(permitsStatusChange('SUSPENDED', 'ACTIVE')).toBe(true);
  expect(permitsStatusChange('SUSPENDED', 'DEACTIVATED')).toBe(true);
  expect(permitsStatusChange('DEACTIVATED', 'ACTIVE')).toBe(false);
});
