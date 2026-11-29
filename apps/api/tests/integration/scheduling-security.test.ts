import { expect, it } from 'vitest';
import { HRA_PERMISSIONS, HRA_ROLE_PERMISSIONS } from '../../prisma/seeds/synthetic.seed.js';
import { hasHraPermission } from '../../src/modules/access-control/rbac-policy.js';

it('extends DEMO grants by action while retaining prior permissions and denying cross-role actions', () => {
  const scheduling = new Set(['availability', 'policy', 'physician', 'schedule', 'exception']);
  const pairs = (role: keyof typeof HRA_ROLE_PERMISSIONS) =>
    HRA_ROLE_PERMISSIONS[role]
      .filter(({ resource }) => scheduling.has(resource))
      .map(({ resource, action }) => resource + ':' + action)
      .sort();
  expect(pairs('PACIENTE')).toEqual(['availability:read']);
  expect(pairs('ADMISION_HRA')).toEqual([
    'availability:read',
    'exception:manage',
    'physician:manage',
    'schedule:change_capacity',
    'schedule:prepare',
    'schedule:publish',
    'schedule:resume',
    'schedule:withdraw',
  ]);
  expect(pairs('ADMIN_SEGURIDAD')).toEqual(['availability:read', 'policy:manage']);
  expect(hasHraPermission(HRA_ROLE_PERMISSIONS.ADMISION_HRA, 'policy', 'manage')).toBe(false);
  expect(hasHraPermission(HRA_ROLE_PERMISSIONS.ADMIN_SEGURIDAD, 'schedule', 'publish')).toBe(false);
  expect(hasHraPermission(HRA_ROLE_PERMISSIONS.ADMIN_SEGURIDAD, 'hra_catalog', 'manage')).toBe(
    true,
  );
  expect(
    hasHraPermission(HRA_ROLE_PERMISSIONS.ADMISION_HRA, 'hospital_record', 'link_account'),
  ).toBe(true);
  expect(hasHraPermission(HRA_ROLE_PERMISSIONS.PACIENTE, 'digital_account', 'read_own')).toBe(true);
  for (const { resource, action } of HRA_PERMISSIONS) {
    expect(
      Object.values(HRA_ROLE_PERMISSIONS).some((role) => hasHraPermission(role, resource, action)),
    ).toBe(true);
  }
});
