import { pathToFileURL } from 'node:url';
import {
  EstablishmentOperationalStatus,
  RoleCode,
  type PrismaClient,
} from '../../src/generated/prisma/client.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { getEnv } from '../../src/config/env.js';
import { HRA_PERMISSIONS } from '../../src/modules/access-control/rbac-policy.js';

export { HRA_PERMISSIONS };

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

export const HRA_ROLE_PERMISSIONS: Readonly<
  Record<RoleCode, ReadonlyArray<{ resource: string; action: string }>>
> = {
  [RoleCode.PACIENTE]: [
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'hospital_record', action: 'read_own_linked' },
    { resource: 'hra_establishment', action: 'read' },
    { resource: 'hra_catalog', action: 'read_active' },
  ],
  [RoleCode.ADMISION_HRA]: [
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'hospital_record', action: 'link_account' },
    { resource: 'hra_establishment', action: 'read' },
    { resource: 'hra_catalog', action: 'read_active' },
  ],
  [RoleCode.ADMIN_SEGURIDAD]: [
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'digital_account', action: 'manage_status' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'role_assignment', action: 'manage' },
    { resource: 'mfa', action: 'reset_other' },
    { resource: 'security_audit', action: 'read' },
    { resource: 'hospital_record', action: 'link_account' },
    { resource: 'hra_establishment', action: 'read' },
    { resource: 'hra_establishment', action: 'manage' },
    { resource: 'hra_catalog', action: 'read_active' },
    { resource: 'hra_catalog', action: 'manage' },
  ],
};

export const SYNTHETIC_HRA_ESTABLISHMENT = {
  singletonKey: 1,
  institutionalCode: 'HRA-SYN-EST-01',
  name: 'Hospital Regional de Ayacucho (Entorno Sintético)',
  address: 'Av. Independencia Sintética 100, Ayacucho',
  contactChannel: 'contacto.hra@synthetic.hra.local',
  generalHours: 'Lunes a Sábado 07:00 - 19:00 (Referencial Sintético)',
  operationalStatus: EstablishmentOperationalStatus.OPERATIONAL,
  isSynthetic: true,
} as const;

export const SYNTHETIC_SPECIALTIES = [
  {
    code: 'MED-GEN',
    name: 'Medicina General Sintética',
    description: 'Atención ambulatoria administrativa de medicina general sintética.',
    isSynthetic: true,
  },
  {
    code: 'PED-GEN',
    name: 'Pediatría Sintética',
    description: 'Atención ambulatoria administrativa de pediatría sintética.',
    isSynthetic: true,
  },
  {
    code: 'GIN-OBS',
    name: 'Ginecología y Obstetricia Sintética',
    description: 'Atención ambulatoria administrativa de ginecología sintética.',
    isSynthetic: true,
  },
] as const;

export const SYNTHETIC_CONSULTATION_ROOMS = [
  {
    specialtyCode: 'MED-GEN',
    code: 'CONS-101',
    name: 'Consultorio Sintético 101',
    internalLocation: 'Pabellón A - Piso 1 - Ambiente 101',
    isSynthetic: true,
  },
  {
    specialtyCode: 'MED-GEN',
    code: 'CONS-102',
    name: 'Consultorio Sintético 102',
    internalLocation: 'Pabellón A - Piso 1 - Ambiente 102',
    isSynthetic: true,
  },
  {
    specialtyCode: 'PED-GEN',
    code: 'CONS-201',
    name: 'Consultorio Sintético 201',
    internalLocation: 'Pabellón B - Piso 2 - Ambiente 201',
    isSynthetic: true,
  },
] as const;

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
const SYNTHETIC_ESTABLISHMENT_CODE_PATTERN = /^HRA-SYN-[A-Z0-9-]{2,24}$/;

function normalizeSeedCode(raw: string): string {
  return raw.trim().toUpperCase();
}

function normalizeSeedName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export async function seedSyntheticData(prisma: PrismaClient): Promise<void> {
  if (
    !SYNTHETIC_HRA_ESTABLISHMENT.isSynthetic ||
    !SYNTHETIC_ESTABLISHMENT_CODE_PATTERN.test(SYNTHETIC_HRA_ESTABLISHMENT.institutionalCode)
  ) {
    throw new Error(
      `Establecimiento rechazado por política de datos sintéticos (FR-014): ${SYNTHETIC_HRA_ESTABLISHMENT.institutionalCode}`,
    );
  }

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

    // Semillas de SPEC-002 estrictamente no destructivas (update: {}):
    // las ejecuciones repetidas jamás sobrescriben ediciones, desactivaciones ni cambios administrativos.
    const establishment = await tx.hraEstablishment.upsert({
      where: { singletonKey: 1 },
      update: {},
      create: SYNTHETIC_HRA_ESTABLISHMENT,
    });

    const specialtyIds = new Map<string, string>();
    for (const spec of SYNTHETIC_SPECIALTIES) {
      const code = normalizeSeedCode(spec.code);
      const name = spec.name.trim().replace(/\s+/g, ' ');
      const nameNormalized = normalizeSeedName(name);
      const existing = await tx.specialty.findFirst({
        where: {
          establishmentId: establishment.id,
          OR: [{ codeNormalized: code }, { nameNormalized }],
        },
        select: { id: true },
      });

      const saved =
        existing ??
        (await tx.specialty.create({
          data: {
            establishmentId: establishment.id,
            code,
            codeNormalized: code,
            name,
            nameNormalized,
            description: spec.description,
            isActive: true,
            deactivatedAt: null,
            isSynthetic: true,
          },
          select: { id: true },
        }));

      specialtyIds.set(code, saved.id);
    }

    for (const room of SYNTHETIC_CONSULTATION_ROOMS) {
      const specialtyId = specialtyIds.get(normalizeSeedCode(room.specialtyCode));
      if (!specialtyId) {
        continue;
      }
      const code = normalizeSeedCode(room.code);
      const name = room.name.trim().replace(/\s+/g, ' ');
      const nameNormalized = normalizeSeedName(name);
      const existing = await tx.consultationRoom.findFirst({
        where: {
          establishmentId: establishment.id,
          OR: [{ codeNormalized: code }, { nameNormalized }],
        },
        select: { id: true },
      });

      if (!existing) {
        await tx.consultationRoom.create({
          data: {
            establishmentId: establishment.id,
            specialtyId,
            code,
            codeNormalized: code,
            name,
            nameNormalized,
            internalLocation: room.internalLocation,
            isActive: true,
            deactivatedAt: null,
            isSynthetic: true,
          },
        });
      }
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
