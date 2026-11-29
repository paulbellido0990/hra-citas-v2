import { pathToFileURL } from 'node:url';
import { RoleCode, type PrismaClient } from '../../src/generated/prisma/client.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { getEnv } from '../../src/config/env.js';

export const HRA_ROLES = [
  {
    code: RoleCode.PACIENTE,
    description: 'Persona usuaria del HRA con acceso estándar mínimo a sus propios recursos.',
    isPrivileged: false,
  },
  {
    code: RoleCode.ADMISION_HRA,
    description:
      'Personal administrativo del HRA autorizado para vinculación explícita de registros hospitalarios.',
    isPrivileged: true,
  },
  {
    code: RoleCode.ADMIN_SEGURIDAD,
    description:
      'Administrador de seguridad del HRA con gestión de roles, estado de cuentas, reset MFA y consulta de auditoría.',
    isPrivileged: true,
  },
] as const;

export const HRA_PERMISSIONS = [
  { resource: 'digital_account', action: 'read_own' },
  { resource: 'digital_account', action: 'manage_status' },
  { resource: 'session', action: 'manage_own' },
  { resource: 'role_assignment', action: 'manage' },
  { resource: 'mfa', action: 'reset_other' },
  { resource: 'security_audit', action: 'read' },
  { resource: 'hospital_record', action: 'read_own_linked' },
  { resource: 'hospital_record', action: 'link_account' },
] as const;

export const HRA_ROLE_PERMISSIONS: Readonly<
  Record<RoleCode, ReadonlyArray<{ resource: string; action: string }>>
> = {
  [RoleCode.PACIENTE]: [
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'hospital_record', action: 'read_own_linked' },
  ],
  [RoleCode.ADMISION_HRA]: [
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'hospital_record', action: 'link_account' },
  ],
  [RoleCode.ADMIN_SEGURIDAD]: [
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'digital_account', action: 'manage_status' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'role_assignment', action: 'manage' },
    { resource: 'mfa', action: 'reset_other' },
    { resource: 'security_audit', action: 'read' },
    { resource: 'hospital_record', action: 'link_account' },
  ],
};

export const SYNTHETIC_HOSPITAL_RECORDS = [
  {
    syntheticDni: '90000001',
    hraHistoryCode: 'HRA-SYN-0001',
    fullName: 'Persona Sintética Uno HRA',
    isSynthetic: true,
  },
  {
    syntheticDni: '90000002',
    hraHistoryCode: 'HRA-SYN-0002',
    fullName: 'Persona Sintética Dos HRA',
    isSynthetic: true,
  },
  {
    syntheticDni: '90000003',
    hraHistoryCode: 'HRA-SYN-0003',
    fullName: 'Persona Sintética Tres HRA',
    isSynthetic: true,
  },
] as const;

const SYNTHETIC_DNI_PATTERN = /^9\d{7}$/;
const SYNTHETIC_HISTORY_PATTERN = /^HRA-SYN-\d{4,}$/;

export async function seedSyntheticData(prisma: PrismaClient): Promise<void> {
  for (const record of SYNTHETIC_HOSPITAL_RECORDS) {
    if (
      !record.isSynthetic ||
      !SYNTHETIC_DNI_PATTERN.test(record.syntheticDni) ||
      !SYNTHETIC_HISTORY_PATTERN.test(record.hraHistoryCode)
    ) {
      throw new Error(
        `Registro rechazado por política de datos sintéticos (FR-016): ${record.hraHistoryCode}`,
      );
    }
  }

  await prisma.$transaction(async (tx) => {
    const roleIds = new Map<RoleCode, string>();
    for (const role of HRA_ROLES) {
      const saved = await tx.role.upsert({
        where: { code: role.code },
        update: {
          description: role.description,
          isPrivileged: role.isPrivileged,
        },
        create: role,
      });
      roleIds.set(saved.code, saved.id);
    }

    const permissionIds = new Map<string, string>();
    for (const permission of HRA_PERMISSIONS) {
      const saved = await tx.permission.upsert({
        where: {
          resource_action: {
            resource: permission.resource,
            action: permission.action,
          },
        },
        update: {},
        create: permission,
      });
      permissionIds.set(`${saved.resource}:${saved.action}`, saved.id);
    }

    for (const [roleCode, permissions] of Object.entries(HRA_ROLE_PERMISSIONS) as Array<
      [RoleCode, ReadonlyArray<{ resource: string; action: string }>]
    >) {
      const roleId = roleIds.get(roleCode);
      if (!roleId) {
        throw new Error(`Rol no encontrado durante la semilla: ${roleCode}`);
      }
      for (const permission of permissions) {
        const permissionId = permissionIds.get(`${permission.resource}:${permission.action}`);
        if (!permissionId) {
          throw new Error(
            `Permiso no encontrado durante la semilla: ${permission.resource}:${permission.action}`,
          );
        }
        await tx.rolePermission.upsert({
          where: {
            roleId_permissionId: {
              roleId,
              permissionId,
            },
          },
          update: {},
          create: {
            roleId,
            permissionId,
          },
        });
      }
    }

    for (const record of SYNTHETIC_HOSPITAL_RECORDS) {
      await tx.hospitalRecord.upsert({
        where: { syntheticDni: record.syntheticDni },
        update: {
          hraHistoryCode: record.hraHistoryCode,
          fullName: record.fullName,
          isSynthetic: true,
        },
        create: record,
      });
    }
  });
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const env = getEnv();
  const db = createDatabaseContext(env.DATABASE_URL);
  seedSyntheticData(db.prisma)
    .then(() => {
      console.log('Semillas sintéticas del HRA aplicadas de forma idempotente.');
    })
    .finally(async () => {
      await db.disconnect();
    });
}
